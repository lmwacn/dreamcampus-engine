const scopes = {
  nearby: {label:'附近', hint:'仅当前场景 100 米内的同学可见'},
  school: {label:'全校', hint:'本校所有在线同学可见，含其他楼层和校区'},
}

// 只把当前实时消息渲染到一个可见位置。关闭、换频道、切场景及重连时均不回放。
export function createChat(chat, lines, events, notify) {
  const text = chat.querySelector('#co-text')
  const feed = chat.querySelector('#co-feed')
  const submit = chat.querySelector('button[type=submit]')
  const error = chat.querySelector('.co-error')
  const tabs = chat.querySelectorAll('[data-scope]')
  const drafts = {nearby:'', school:''}
  let scope = 'nearby', sendTimer

  function clear() {
    feed.replaceChildren()
    lines.replaceChildren()
    events.clearSpeech()
  }
  function select(next) {
    clear()
    drafts[scope] = text.value
    scope = next
    text.value = drafts[next]
    error.textContent = ''
    const {label,hint} = scopes[next]
    for (const tab of tabs) tab.setAttribute('aria-pressed',String(tab.dataset.scope === next))
    chat.querySelector('#co-range').textContent = hint
    text.placeholder = '发送到' + label + '…'
    submit.setAttribute('aria-label','发送到' + label)
    feed.setAttribute('aria-label',label + '实时消息')
  }
  for (const tab of tabs) {
    tab.onclick = () => {
      if (tab.dataset.scope !== scope) select(tab.dataset.scope)
      text.focus()
    }
  }
  function pending(value) {
    text.readOnly = submit.disabled = value
    for (const tab of tabs) tab.disabled = value
    if (!value) clearTimeout(sendTimer)
  }
  function fail(message) {
    pending(false)
    if (!chat.open) return notify(message)
    error.textContent = message
    text.focus()
  }
  chat.querySelector('form').onsubmit = e => {
    e.preventDefault()
    if (text.readOnly) return
    const content = text.value.trim()
    if (!content || [...content].length > 100) return fail('消息请输入 1 至 100 个字')
    if (!events.send(content,scope)) return fail('消息未发出，请等待连接恢复后再试')
    error.textContent = ''
    pending(true)
    sendTimer = setTimeout(() => fail('尚未收到发送确认，草稿已保留'),10000)
  }
  select('nearby')
  return {
    fail,
    open() {
      clear()
      error.textContent = ''
      chat.showModal()
    },
    // 同一个连接只等一条回显，发送中不允许切换范围。失败和重连均保留草稿。
    receive(message,mine) {
      if (mine && text.readOnly && message.scope === scope && text.value.trim() === message.text) {
        pending(false)
        drafts[scope] = text.value = ''
        if (chat.open) chat.close()
      }
      if (chat.open && message.scope !== scope) return false
      const target = chat.open ? feed : lines
      const row = document.createElement('div')
      const who = document.createElement('b'), body = document.createElement('span')
      row.dataset.scope = message.scope
      who.textContent = scopes[message.scope].label + ' · ' + message.name
      who.style.setProperty('--player',message.color)
      body.textContent = message.text
      row.append(who,body)
      target.append(row)
      if (target.childElementCount > (chat.open ? 8 : 3)) target.firstElementChild.remove()
      if (chat.open) feed.scrollTop = feed.scrollHeight
      setTimeout(() => row.remove(),chat.open ? 18000 : 6200)
      // 面板内已经显示，不在遮罩后再留一份头顶气泡。
      return !chat.open
    },
    close() { feed.replaceChildren() },
    offline() { pending(false); clear() },
    reset() {
      pending(false)
      drafts.nearby = drafts.school = text.value = ''
      select('nearby')
    },
  }
}
