import { photosStyle } from './photos-style.js'

const template = `
  <style>${photosStyle}</style>
  <div class="cp-header">
    <div><h2 id="cp-title">实景照片</h2><p id="cp-location"></p></div>
    <button type="button" class="cp-x" id="cp-close" aria-label="关闭实景照片">
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>
    </button>
  </div>
  <div class="cp-tabs" role="group" aria-label="实景照片">
    <button id="cp-add" type="button" aria-controls="cp-form">添加照片</button>
    <button id="cp-view" type="button" aria-controls="cp-gallery">附近照片</button>
  </div>
  <form id="cp-form">
    <fieldset id="cp-fields">
      <div>
        <div class="cp-guide"><b>当前画面</b><span>点图标记参考位置</span></div>
        <button type="button" id="cp-point">
          <canvas id="cp-frame" aria-hidden="true"></canvas>
          <i id="cp-pin" aria-hidden="true"></i>
        </button>
      </div>
      <label class="cp-file">
        <input id="cp-file" type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择实拍照片" required>
        <img id="cp-preview" alt="实拍照片预览" hidden>
        <b id="cp-file-label">选择实拍照片</b>
        <small id="cp-formats">JPG、PNG、WebP，最多 10 MB、2400 万像素</small>
      </label>
      <label class="cp-year">拍摄年份<select id="cp-year"><option value="">不确定</option></select></label>
      <textarea id="cp-note" rows="2" aria-label="补充说明" placeholder="门窗、树木或旧校牌等细节（选填）" maxlength="200"></textarea>
      <label class="cp-share"><input type="checkbox" id="cp-share">同意审核后在此地点公开展示</label>
      <p class="cp-hint">默认仅供建模参考。请使用有权提交的照片，避开人脸和个人信息。</p>
      <p id="cp-error" role="alert"></p>
      <button type="submit" class="cp-submit" id="cp-submit" disabled>提交照片</button>
    </fieldset>
  </form>
  <div id="cp-gallery" hidden>
    <p id="cp-info" role="status"></p>
    <button type="button" class="cp-link" id="cp-reload" hidden>重新加载</button>
    <div class="cp-list" id="cp-list"></div>
  </div>
  <div id="cp-success" class="cp-done" hidden>
    <strong>照片已提交</strong>
    <p id="cp-result" role="status"></p>
    <button type="button" class="cp-submit" id="cp-done">完成</button>
  </div>
`

async function request(url, signal, body) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', body, signal, cache:'no-store', mode:'same-origin',
  })
  if (!response.ok) {
    const message = response.headers.get('Content-Type')?.startsWith('text/plain') && (await response.text()).trim()
    throw Error(message || '照片服务请求失败（' + response.status + '）')
  }
  return response.json()
}

function renderPhoto(item) {
  const src = new URL(item.url, location.href)
  if (src.origin !== location.origin || src.pathname !== '/api/photos') throw Error('照片地址不正确')
  const row = document.createElement('figure')
  const image = new Image()
  const caption = document.createElement('figcaption')
  const note = document.createElement('b')
  image.loading = 'lazy'
  image.alt = item.note || '附近实景照片'
  image.onerror = () => {
    image.hidden = true
    const error = document.createElement('p')
    error.setAttribute('role','alert')
    error.textContent = '图片未能加载，请重新打开附近照片。'
    row.prepend(error)
  }
  image.src = src.href
  caption.textContent = (item.year ? item.year + ' 年' : '拍摄年份不详') + ' · 距此 ' + Math.round(item.distance) + ' 米'
  if (item.note) {
    note.textContent = item.note
    caption.append(note)
  }
  row.append(image,caption)
  return row
}

// 画面仅留在本页供定位，服务端接收用户选择的实拍图与当前观察点。
// 需要在 WebGL 重新绘制的同一帧复制画布，避免读取已被浏览器回收的颜色缓冲。
export function createPhotos({ school, title, canvas, getPoseSnapshot, renderPhotoView, getPhotoPlace }) {
  const dialog = document.createElement('dialog')
  dialog.id = 'co-photos-panel'
  dialog.setAttribute('aria-labelledby','cp-title')
  dialog.innerHTML = template
  const el = name => dialog.querySelector('#cp-' + name)
  const form = el('form'), point = el('point'), frame = el('frame'), preview = el('preview')
  const file = el('file'), send = el('submit'), list = el('list')
  const add = el('add'), view = el('view')
  const year = el('year')
  for (let y = new Date().getFullYear(); y >= 1900; y--) year.add(new Option(String(y),String(y)))

  let pose, endpoint, pinX, pinY, localURL, controller, upload = false
  function pin(x,y) {
    pinX = Math.min(1,Math.max(0,x))
    pinY = Math.min(1,Math.max(0,y))
    el('pin').style.left = pinX * 100 + '%'
    el('pin').style.top = pinY * 100 + '%'
    point.setAttribute('aria-label','标记位置，距左 ' + Math.round(pinX*100) + '%，距上 ' + Math.round(pinY*100) + '%。可用方向键调整')
  }
  point.onclick = event => {
    if (!event.detail) return
    const box = frame.getBoundingClientRect()
    pin((event.clientX-box.left)/box.width,(event.clientY-box.top)/box.height)
  }
  point.onkeydown = event => {
    const step = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key]
    if (!step) return
    event.preventDefault()
    pin(pinX+step[0]/40,pinY+step[1]/40)
  }
  function clearPreview() {
    send.disabled = true
    preview.hidden = true
    preview.removeAttribute('src')
    el('file-label').textContent = '选择实拍照片'
    el('formats').hidden = false
    if (localURL) URL.revokeObjectURL(localURL)
    localURL = undefined
  }
  file.onchange = async () => {
    clearPreview()
    const img = file.files[0]
    el('error').textContent = ''
    if (!img) return
    if (!['image/jpeg','image/png','image/webp'].includes(img.type) || img.size > 10*1024*1024) {
      el('error').textContent = '请选择 10 MB 以内的 JPG、PNG 或 WebP 照片。'
      return
    }
    const url = localURL = URL.createObjectURL(img)
    preview.src = url
    try {
      await preview.decode()
    } catch (error) {
      if (url !== localURL) return
      clearPreview()
      el('error').textContent = '无法读取照片，请检查文件是否完整。'
      return
    }
    if (url !== localURL) return
    if (preview.naturalWidth * preview.naturalHeight > 24000000 ||
      Math.max(preview.naturalWidth,preview.naturalHeight) > 12000) {
      clearPreview()
      el('error').textContent = '照片需在 2400 万像素以内，单边不超过 12000 像素。'
      return
    }
    preview.hidden = false
    el('file-label').textContent = '更换照片'
    el('formats').hidden = true
    send.disabled = false
  }
  function saving(value) {
    upload = value
    el('fields').disabled = value
    add.disabled = view.disabled = el('close').disabled = value
    send.textContent = value ? '正在提交…' : '提交照片'
  }
  // 切换页签或关闭后中止旧请求，避免下一处的照片列表被上一次的响应覆盖。
  async function load(body) {
    controller?.abort()
    const current = controller = new AbortController()
    const timer = setTimeout(() => current.abort(), body ? 60000 : 20000)
    try {
      const result = await request(endpoint,current.signal,body)
      if (current !== controller) return
      if (body) {
        if (result.status !== (body.get('share') === 'true' ? 'pending' : 'private') || !result.id)
          throw Error('未能确认提交结果，请联系管理员。')
        form.hidden = true
        el('result').textContent = result.status === 'pending' ? '审核通过后，同学可在此地点附近查看。' : '仅供建模参考，不会公开展示。'
        el('success').hidden = false
        resetForm()
        el('done').focus()
        dialog.scrollTop = 0
      } else {
        const rows = result.photos.map(renderPhoto)
        list.replaceChildren(...rows)
        el('info').textContent = rows.length ? '同场景 20 米内的公开照片，按距离展示最多 12 张。' : '同场景 20 米内还没有公开照片。'
      }
    } catch (error) {
      if (current !== controller) return
      const message = current.signal.aborted ? '请求超时，请检查网络。' :
        error instanceof TypeError ? '网络连接失败，请检查网络。' : error.message
      if (body) el('error').textContent = message
      else {
        el('info').textContent = message
        el('reload').hidden = false
      }
    } finally {
      clearTimeout(timer)
      if (controller === current) {
        if (body) saving(false)
        controller = undefined
      }
    }
  }
  function tab(gallery) {
    if (upload) return
    controller?.abort()
    controller = undefined
    form.hidden = gallery
    el('success').hidden = el('gallery').hidden = true
    add.setAttribute('aria-pressed',String(!gallery))
    view.setAttribute('aria-pressed',String(gallery))
    list.replaceChildren()
    dialog.scrollTop = 0
    if (gallery) {
      el('gallery').hidden = false
      el('reload').hidden = true
      el('info').textContent = '正在查找附近照片…'
      load()
    }
  }
  add.onclick = () => tab(false)
  view.onclick = el('reload').onclick = () => tab(true)
  form.onsubmit = event => {
    event.preventDefault()
    if (upload || send.disabled || !file.files[0] || !pose) return
    const data = new FormData()
    for (const [key,value] of Object.entries({
      yaw:pose.yaw, pitch:pose.pitch, pinX, pinY, year:year.value, note:el('note').value.trim(), share:el('share').checked,
    })) data.append(key,String(value))
    data.append('file',file.files[0],'photo')
    el('error').textContent = ''
    saving(true)
    load(data)
  }
  function resetForm() {
    clearPreview()
    form.reset()
    el('error').textContent = ''
    pin(.5,.5)
  }
  function dispose() {
    controller?.abort()
    controller = undefined
    saving(false)
    resetForm()
    list.replaceChildren()
    frame.width = frame.height = 0
    pose = endpoint = undefined
  }
  dialog.onclose = () => { if (!dialog.open) dispose() }
  dialog.oncancel = event => { if (upload) event.preventDefault() }
  el('close').onclick = el('done').onclick = () => dialog.close()
  function open() {
    dispose()
    tab(false)
    try {
      renderPhotoView()
      pose = getPoseSnapshot()
      const {scene,x,y,z} = pose
      endpoint = '/api/photos?' + new URLSearchParams({ school,scene,x,y,z })
      const scale = Math.min(1,1024 / Math.max(canvas.width,canvas.height))
      frame.width = Math.round(canvas.width * scale)
      frame.height = Math.round(canvas.height * scale)
      point.style.setProperty('--image-aspect',String(frame.width/frame.height))
      frame.getContext('2d').drawImage(canvas,0,0,frame.width,frame.height)
      el('location').textContent = [title,getPhotoPlace()].filter(Boolean).join(' · ')
    } catch (error) {
      console.error(error)
      el('location').textContent = title
      el('error').textContent = '未能读取当前画面，请返回校园后重试。'
      el('fields').disabled = add.disabled = view.disabled = true
    }
    dialog.showModal()
  }
  return { dialog, open, dispose }
}
