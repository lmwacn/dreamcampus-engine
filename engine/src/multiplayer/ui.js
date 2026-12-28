import { style } from './style.js'
import { createChat } from './chat.js'
import { createPhotos } from './photos.js'

const paths = {
  view:'<path d="M3 8V4h4m10 0h4v4m0 8v4h-4M3 16v4h4"/><circle cx="12" cy="9" r="3"/><path d="M7 17a5 5 0 0 1 10 0"/>',
  chat:'<path d="M21 11a8.8 8.8 0 0 1-9 8c-1 0-2-.1-3-.4L4 21l1-5a7.4 7.4 0 0 1-2-5 9 8 0 1 1 18 0Z"/><path d="M8 11h.1m3.9 0h.1m3.9 0h.1" stroke-width="2.7"/>',
  photos:'<rect x="5" y="3" width="17" height="15" rx="3"/><path d="m6 15 4-4 3 3 4-5 5 6M2 7v11q0 3 3 3h13"/><circle cx="11" cy="7.5" r="1"/>',
  up:'<path d="M12 20V4m-7 7 7-7 7 7"/>',
  wave:'<circle cx="10" cy="5" r="2.6"/><path d="M10 9v6m-6-1 6-4 5 .6 2-4M5 21l5-6 4 6m6-18 1 2m-1 5 1-2"/>',
  sit:'<circle cx="7.5" cy="4.5" r="2.5"/><path d="M7 9v7h7l5 5M7 10l5 3h4M3 20h10"/>',
  close:'<path d="M6 6l12 12M18 6 6 18"/>',
  arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',
  back:'<path d="M20 12H4m6-6-6 6 6 6"/>',
}
const icon = key => '<svg viewBox="0 0 24 24" aria-hidden="true">'+paths[key]+'</svg>'
const limit = (text, length) => [...text.trim()].length <= length

const nicknameKey = 'dreamcampus.nickname'

// 只有固定模板使用 HTML。昵称、实时消息和服务端的错误一律作为文本。
export function createUI(options, online, events) {
  const { school, title, root, controls, canvas, notify, isActive } = options
  const layer = document.createElement('div')
  layer.id = 'campus-social'
  layer.dataset.school = school
  layer.innerHTML = `
    <style>${style}</style>
    <div class="co-labels" aria-hidden="true"></div>
    <div class="co-tools" role="group" aria-label="视角与互动">
      <button id="co-status" hidden title="联机与昵称"></button><i></i>
      <button id="co-view" aria-pressed="false">${icon('view')}<span>第一人称</span></button>
      <button id="co-talk" aria-label="聊天" title="聊天 (Enter)" hidden>${icon('chat')}<span>聊天</span></button>
      <button id="co-photos" aria-label="实景照片" title="实景照片" hidden>${icon('photos')}<span>实景照片</span></button>
      <button id="co-wave" aria-label="挥手" title="挥手 (G)" aria-pressed="false">${icon('wave')}</button>
      <button id="co-sit" aria-label="坐下" title="坐下 (X)" aria-pressed="false">${icon('sit')}</button>
    </div>
    <div class="co-update" role="status"></div>
    <dialog id="co-login" aria-labelledby="co-title">
      <div class="co-title"><strong>多人漫游</strong><span class="co-total"></span></div>
      <h1 id="co-title"></h1>
      <form>
        <label for="co-name">你的名字</label>
        <input type="text" id="co-name" required maxlength="24" autocomplete="nickname" placeholder="输入昵称，最多 12 个字" autofocus>
        <label class="co-return" hidden><input type="checkbox" id="co-resume" checked>回到上次离开的位置</label>
        <div class="co-error" role="alert"></div>
        <button type="submit" id="co-enter" class="co-primary" disabled><span>进入校园</span>${icon('arrow')}</button>
      </form>
      <div class="co-links"><a href="/">${icon('back')}切换学校</a><button id="co-alone" type="button">单人漫游</button></div>
    </dialog>
    <dialog id="co-chat" aria-labelledby="co-chat-title" closedby="any">
      <div class="co-heading"><h1 id="co-chat-title">聊天</h1>
        <button id="co-close" aria-label="关闭聊天">${icon('close')}</button>
      </div>
      <div class="co-scopes" role="group" aria-label="发送范围">
        <button id="co-nearby" data-scope="nearby">附近 · 100 米</button>
        <button id="co-school" data-scope="school">全校</button>
      </div>
      <small id="co-range" role="status"></small>
      <div id="co-feed" role="log"></div>
      <form>
        <input type="text" id="co-text" aria-label="聊天内容" required maxlength="200" autocomplete="off" autofocus aria-describedby="co-range" enterkeyhint="send">
        <button type="submit" class="co-primary">${icon('up')}</button>
      </form>
      <div class="co-error" role="alert"></div>
      <small class="co-privacy">仅显示实时消息。调试记录保留 7 天，仅管理员可查。</small>
    </dialog>`
  const $ = id => layer.querySelector('#co-' + id)
  const join = $('login'), chat = $('chat'), name = $('name')
  const tools = layer.querySelector('.co-tools'), lines = layer.querySelector('.co-update')
  const total = layer.querySelector('.co-total')
  const listener = new AbortController()
  const messages = createChat(chat,lines,events,notify)
  const photos = online && options.renderPhotoView ? createPhotos({...options,getPoseSnapshot:events.getPoseSnapshot}) : null
  const busy = () => join.open || chat.open || !!photos?.dialog.open
  const resume = () => { if (!busy()) controls.setPaused(false) }
  const label = (btn, name, key) => {
    btn.setAttribute('aria-label', name)
    btn.title = name + ' (' + key + ')'
  }
  let joined = false, connected = false, loading = false, retry = false, currentName
  function show(open) {
    controls.setPaused(true)
    try {
      open()
    } finally {
      resume()
    }
  }
  function rememberName(value) {
    currentName = value
    try {
      sessionStorage.setItem(nicknameKey,value)
    } catch (error) {
      console.warn('无法同步选校大厅昵称',error)
      notify('浏览器未允许同步大厅昵称')
    }
  }
  function issue(message) {
    const panel = join.open ? join : chat.open ? chat : null
    if (panel) panel.querySelector('.co-error').textContent = message
    else notify(message)
  }
  function press(id, value) { $(id).setAttribute('aria-pressed', String(value)) }
  function view(third) {
    press('view',third)
    label($('view'),third ? '切换到第一人称' : '切换到第三人称','V')
    $('view').querySelector('span').textContent = third ? '第三人称' : '第一人称'
  }
  function action(current) {
    const sitting = current === 'sit'
    label($('sit'),sitting ? '站起' : '坐下','X')
    press('sit',sitting)
    press('wave',current === 'wave')
  }
  function count(n) {
    const title = n + ' 人在线'
    if (total.textContent !== title) total.textContent = title
    if (connected && $('status').textContent !== title) $('status').textContent = title
  }
  function waiting(value) {
    loading = value
    $('enter').disabled = value
    $('alone').disabled = value && !retry
    name.readOnly = value
    $('enter').querySelector('span').textContent = value ? (joined ? '正在更新…' : '正在进入…') :
      retry ? '重新连接' : joined ? '更新昵称' : '进入校园'
  }
  function openLogin() {
    if (!online || busy()) return
    join.querySelector('.co-error').textContent = ''
    $('alone').textContent = joined ? '退出联机' : '单人漫游'
    if (joined) name.value = currentName
    waiting(false)
    show(() => join.showModal())
    if (!joined) events.load()
    else name.select()
  }
  function playing(active,keepOpen = false) {
    joined = connected = active
    $('talk').hidden = !active
    $('photos').hidden = !active || !photos
    $('status').hidden = !online
    $('status').textContent = active ? '已连接' : '加入联机'
    $('status').toggleAttribute('data-away',!active)
    if (!keepOpen && join.open) join.close()
  }
  function compose() {
    if (!joined) return openLogin()
    if (!connected) return notify('正在重连，恢复连接后可以发言')
    show(messages.open)
  }
  function invoke(fn) {
    if (busy() || !isActive()) return
    // 鼠标锁定时保留原锁定状态，键盘操作后不将焦点留在按钮上。
    canvas.focus({preventScroll:true})
    fn()
  }
  const keys = {KeyV:events.view, KeyG:events.wave, KeyX:events.sit}
  if (online) keys.Enter = compose
  window.addEventListener('keydown', e => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented ||
      e.target.isContentEditable || e.target.closest?.('input,textarea,select,dialog') || busy() || !isActive()) return
    if (e.code === 'Enter' && e.target.closest?.('button,a')) return
    if (!keys[e.code]) return
    e.preventDefault()
    invoke(keys[e.code])
  }, {signal:listener.signal})
  $('view').onclick = () => invoke(events.view)
  $('wave').onclick = () => invoke(events.wave)
  $('sit').onclick = () => invoke(events.sit)
  $('talk').onclick = () => invoke(compose)
  if (photos) {
    layer.append(photos.dialog)
    photos.dialog.addEventListener('close', resume, {signal:listener.signal})
    $('photos').onclick = () => invoke(() => {
      if (!connected) return notify('正在重连，恢复连接后可使用实景照片')
      show(photos.open)
    })
  }
  $('status').onclick = () => invoke(openLogin)
  $('close').onclick = () => chat.close()
  $('title').textContent = title
  join.oncancel = e => {
    if (!loading) return
    e.preventDefault()
    issue('正在连接校园，请稍候')
  }
  join.onclose = () => {
    resume()
    if (!joined) playing(false)
  }
  chat.onclose = () => {
    if (!chat.open) messages.close()
    resume()
  }
  $('alone').onclick = () => {
    events.leave()
    playing(false)
  }
  join.querySelector('form').onsubmit = e => {
    e.preventDefault()
    if (loading) return
    issue('')
    if (retry) return events.load()
    if (!name.value.trim() || !limit(name.value,12)) return issue('昵称请输入 1 至 12 个字')
    waiting(true)
    events.enter(name.value.trim(),!$('resume').parentElement.hidden && $('resume').checked)
  }
  view(false)
  // 受限内嵌预览不挂载登录与聊天表单，防止浏览器尝试把宿主焦点交给跨域输入框。
  if (!online) {
    join.remove()
    chat.remove()
  } else {
    try {
      name.value = sessionStorage.getItem(nicknameKey) || ''
    } catch (error) {
      console.warn('无法读取选校大厅昵称',error)
      notify('浏览器未允许读取大厅昵称')
    }
  }
  root.append(layer)
  return {
    labels: layer.querySelector('.co-labels'),
    get busy() { return busy() },
    openLogin, count, view, action, receive:messages.receive, issue, chatFailed:messages.fail,
    show(visible) {
      if (tools.hidden === visible) tools.hidden = lines.hidden = this.labels.hidden = !visible
    },
    resetChat:messages.reset,
    loading() {
      retry = false
      $('enter').disabled = true
      name.required = true
      join.querySelector('.co-error').textContent = ''
    },
    ready(profile, canRestore) {
      if (!name.value) name.value = profile.name
      count(profile.online)
      $('resume').parentElement.hidden = !canRestore
      waiting(false)
    },
    failed(message, reload) {
      retry = reload
      name.required = !reload
      waiting(false)
      if (join.open) issue(message)
    },
    welcome(player,reconnecting) {
      rememberName(player.name)
      if (!reconnecting || !join.open) name.value = currentName
      $('resume').parentElement.hidden = true
      if (reconnecting && busy()) issue('')
      playing(true,reconnecting)
      waiting(false)
    },
    renamed(player) {
      rememberName(player.name)
      name.value = player.name
      waiting(false)
      join.close()
    },
    offline(message, reconnecting) {
      if (!reconnecting) return this.failed(message, false)
      connected = false
      messages.offline()
      waiting(false)
      $('status').textContent = '重连中…'
      $('status').toggleAttribute('data-away',true)
      if (chat.open || join.open) issue('连接中断，正在重连')
    },
    dispose() {
      messages.reset()
      photos?.dispose()
      listener.abort()
      if (busy()) controls.setPaused(false)
      layer.remove()
    },
  }
}
