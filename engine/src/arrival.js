// 在主包前直接执行。进度只由已完成的加载节点推进，长时间没有进展才提供重试。
(() => {
  const host = document.currentScript.parentElement
  const find = selector => host.querySelector(selector)
  const bar = find('progress'), plane = find('.dc-plane')
  const phase = find('.dc-info span'), ratio = find('.dc-info b')
  const delay = find('.dc-delay'), retry = find('.dc-retry')
  let timeout
  retry.onclick = () => location.reload()

  function reset() {
    clearTimeout(timeout)
    delay.hidden = retry.hidden = true
    host.removeAttribute('data-failed')
  }
  function show(text, percent) {
    reset()
    phase.textContent = text
    host.hidden = false
    plane.hidden = percent == null
    ratio.textContent = percent == null ? '' : percent + '%'
    if (percent == null) bar.removeAttribute('value')
    else {
      bar.value = percent
      plane.style.left = percent + '%'
    }
  }
  function wait(text, percent) {
    show(text, percent)
    timeout = setTimeout(() => {
      if (!host.hidden) delay.hidden = retry.hidden = false
    }, 25000)
  }
  function fail(text) {
    show(text)
    retry.hidden = false
    host.dataset.failed = ''
  }
  // 给浏览器一次合成机会再执行耗时的同步建模。后台标签页不依赖被暂停的动画帧。
  function paint() {
    if (document.hidden) return Promise.resolve()
    return new Promise(resolve => {
      const timeout = setTimeout(resolve, 120)
      requestAnimationFrame(() => {
        clearTimeout(timeout)
        setTimeout(resolve, 0)
      })
    })
  }
  function loadError(event) {
    if (event.target instanceof HTMLScriptElement || event instanceof ErrorEvent) {
      fail('校园程序加载失败，请检查网络后重试。')
    }
  }
  window.addEventListener('error', loadError, true)
  host.arrival = {
    wait, fail,
    recover() {
      show('正在恢复刚才的画面…')
      retry.hidden = false
    },
    stage(percent, text) {
      window.removeEventListener('error', loadError, true)
      wait(text, percent)
      return paint()
    },
    async finish() {
      show('校园已就绪', 100)
      await paint()
      if (bar.value === 100) host.hidden = true
    },
    hide() {
      reset()
      host.hidden = true
    },
  }
  wait(phase.textContent)
})()
