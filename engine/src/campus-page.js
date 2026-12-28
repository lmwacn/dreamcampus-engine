// 构建期装配。首屏独立于 Three.js 和校园大脚本，下载、解析失败时仍能提示用户。
import { readFile } from 'node:fs/promises'

export async function campusPage(template, styles, cover) {
  const [arrival, css, hud, image] = await Promise.all([
    readFile(new URL('./arrival.js', import.meta.url), 'utf8'),
    readFile(new URL('./arrival.css', import.meta.url), 'utf8'),
    readFile(new URL('./hud.css', import.meta.url), 'utf8'),
    readFile(cover, 'base64'),
  ])
  if (!template.includes('<!-- campus-arrival -->') || !template.includes('/* CSS */')) {
    throw new Error('校园页面缺少加载界面或样式插槽')
  }
  return template
    .replace('/* CSS */', () => [styles, hud, css, `.dc-cover{background-image:url(data:image/webp;base64,${image})}`].join('\n'))
    .replace('<!-- campus-arrival -->', () => `
      <div class="dc-cover" aria-hidden="true"></div>
      <div class="dc-track">
        <i class="dc-plane" hidden aria-hidden="true">
          <svg viewBox="0 0 60 56" width="30" height="28">
            <path fill="#0071e8" d="M3 25 Q0 23 4 21 L54 2 Q59 0 57 5 L44 51 Q43 55 39 52 L24 39 L15 48 L15 32Z"/>
            <path d="M15 32 54 5 20 36 15 48" fill="#bbdeff"/><path d="M20 36 15 48 25 40" fill="#0053b5"/>
          </svg>
        </i>
        <progress max="100" aria-label="进校进度"></progress>
        <div class="dc-info"><span>正在读取校园资源…</span><b></b></div>
      </div>
      <p class="dc-delay" hidden>这一步用时较长，可以继续等待或重新加载。</p>
      <button type="button" class="dc-retry" hidden>重新加载</button>
      <script data-arrival>${arrival}</script>`)
}
