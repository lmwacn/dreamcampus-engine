# 造梦校园引擎（DreamCampus Engine）

> 造梦校园，把记忆里的校园，变成你梦想中的世界。

纯 ES 模块，无运行时依赖。各模块单独导入，构建学校时由 esbuild 内联到独立 HTML。引擎不加载场景或注册全局单例。

## 智能体创作

引擎提供 [DreamCampus Skill](../.agents/skills/dreamcampus/SKILL.md) 与[统一命令](../docs/智能体开发.md)。在项目根目录运行 `./dreamcampus schools` 查询项目，`./dreamcampus verify 学校ID` 构建、检查并复拍。创建可进入的多层教学楼见[校园建造](docs/校园建造.md)，自带静态模型见[模型接入](docs/模型接入.md)。

教室板书、课本批注和习字纸共用[手写文字](docs/手写文字.md)。学校决定正文、书写者和书写速度，离线字库与笔触由引擎提供。

## 环境接入

学校从 `src/school.json` 读取纬度、模型北向、初始太阳时、季节和天气。支持 JSON Schema 的编辑器会按[配置说明](school.schema.json)提示字段和选项。修改后重新构建，已有照片机位仍可保留自己的时刻和天气。

学校统一从 `@dreamcampus/engine/campus` 获取时钟、时段、季节、天气和天球，从 `@dreamcampus/engine/sky.jpg` 读取共用云图。普通室外场景用 `@dreamcampus/engine/outdoors` 的 `mountOutdoors` 连接原生控件与 Three.js 场景。已有场景可保留自己的材质、灯光、后处理和室内曝光。

在独立项目根目录执行 `./dreamcampus create 学校ID "校名"` 建立空白场地。日照和天气见[环境接入](docs/环境接入.md)。

## 写实画质

新校模板使用统一画质预算、测光、近场反弹、高光合成和时域抗锯齿。现有学校可分别接入玻璃、材质、室内光与地面天气。见[写实渲染接入](docs/写实渲染.md)和[渲染性能复测](docs/渲染性能.md)。

## 墙面和地面防闪烁

引擎提供静态表面消隐、飞行净空与阴影稳定。建模入口和边界见[防闪烁说明](docs/防闪烁.md)。运行学校构建命令会生成[相邻表面检查报告](docs/构建检查.md)。

## 接入和更新

在引擎目录安装开发依赖并运行测试。

```sh
npm ci
npm test
```

在项目根目录统一声明一份本地目录依赖，指向本仓库的 `engine/`。用 `./dreamcampus upgrade` 同步根目录的链接与锁文件，随后用 `./dreamcampus verify` 验收。学校目录只保留自己的第三方依赖。完整说明见[学校接入指南](../docs/学校接入指南.md)。

## 多人漫游与双视角

接口参数、控制器与渲染循环见[引擎使用说明](使用说明.md)。从项目根目录运行 `./dreamcampus verify 学校ID --online`，测试使用临时数据库和随机回环端口，实际打开桌面与触屏浏览器，验证昵称、动作、双频道聊天和位置恢复。自定义跨场景、重连和人群测试的路线保存在项目。后端协议和压测见[联机协议](../server/联机协议.md)。

已构建独立页面并实现标准工具栏、飞行和鼠标锁定时，可在引擎包目录运行 `node scripts/check-schools.mjs /项目路径/学校目录`，可追加多个目标。

## 沿路的光线和反射

`@dreamcampus/engine/photometry` 导出 `createPhotometry(T, renderer, small, displayEncoded)`。每个视口保留独立的测光和前帧历史。输入为同一相机渲染的颜色和深度，场景稳定标识用作 `key`。合成器已输出显示颜色时传 `displayEncoded=true`。线性光管线将 sRGB 编解码交给附件和最后的显示着色器。

1. 在更新相机矩阵、绘制场景后调用 `begin(camera, target, { key, hour, day, grey, response, instant, through, invalidate })`。测光在 GPU 上取 16 × 9 个点，以画面中央为主，按明暗变化速度分别调整曝光。`grey` 为目标灰度的以 2 为底的对数，`day`、`response` 控制白天和室内外的响应强度，`instant` 用于照片或减少动态效果。
2. 将 `uniforms` 交给遮蔽和合成着色器。已有的遮蔽遍历通过 `gatherLight` 在第二个颜色附件记录邻近反弹光和接触影。`applyLight` 在合成阶段读取双边滤波后的结果和测光值。只累加屏幕上可见的附近表面，不推算画面背后的间接光。
3. 动态漫游绘入 `frame` 并调用 `present()`。已另做静态超采样时可用 `present(target, false)` 直接显示。重投影使用上一帧的投影矩阵、对数深度和当前帧的亮度色差范围，遇到遮挡突变、跨场景或视点跳跃就舍弃旧画面。机位与投影矩阵都不变时按同一像素读取上一帧。相同颜色直接输出，变化的叶缘和草尖只在当前像素与四邻的颜色范围内平滑。门扇移开时，深度和颜色的突变会排除旧边。变焦或偏轴取景仍按矩阵重投影。反射探针重拍时传入 `invalidate: true`，只清除图像历史。连续过门、上下楼或走过连廊，需在坐标切换后的第一帧传入 `through: true`，使曝光连续、旧坐标系的图像失效。显式跳转或拍照始终重新测光。外部资源重建时调用 `reset()`，销毁时调用 `dispose()`。
4. 楼梯用 `@dreamcampus/engine/stairProbe` 按真实踏步、平台和灯具位置估计离屏高光。室内采样、镜面通道和可见性仍由学校实现，避免把地面探针套到所有材质上。

## 树木与环境音

- `@dreamcampus/engine/canopy` 提供枝梢长势、随风弯曲和叶面背光。风相位以弧度传入，连续回绕使用 32π。枝梢在视野中所占的角度越小，高频颤动越弱。树皮、树种、季节颜色和落叶落点由各校决定。
- 在用户勾选环境音后，才从 `@dreamcampus/engine/acoustics` 启用本地合成。树梢、风雨、水声和鸟虫随环境变化。第一视角脚步由实际行走距离触发，换场景时可传入 `soleState` 延续湿鞋状态。参见[环境音接入和验证](docs/环境音.md)。
- `npm test` 覆盖输入、场景切换、测光、重投影、树冠、楼梯高光和声源。接入项目还应实测 WebGL 明暗适应、颜色编码与残影，并检查声音开关、输出与暂停恢复。

## 鼠标环视

`@dreamcampus/engine/pointer` 导出 `createMouseLook({ canvas, canLook, rotate, clear, onChange, onError })`。宿主从用户点击调用 `request()`，仅当浏览器锁定该画布时才将鼠标相对位移传给 `rotate(dx, dy)`。通过下述 controls 模块统一设置灵敏度、方向和画面提示。

- `onChange` 的状态为 `free`、`waiting`、`locked`、`alt`、`paused`。只有 `locked` 可以显示准星和隐藏光标。
- 按住 Alt 暂时解锁，松开时按原状态恢复。面板开关后调用 `sync()` 重查 `canLook()`。要完全退出时调用 `release()`。浏览器自行解锁、窗口失焦和页面转入后台都会清理输入。
- `createControls` 在不透明来源的预览、禁止锁定的同源沙箱或缺少指针锁接口时，直接支持按住左键拖动环视。指定 `dragLook: true` 可让对照页始终采用这种操作。拖动模式在根元素标记 `data-drag-look`，保留光标，松开、失焦或打开面板就停止。
- 浏览器拒绝锁定时，`onError` 提示可直接拖动。普通网页还可单击重试锁定。只有浏览器确认锁定后才会响应未按键的鼠标移动。
- 销毁时调用 `dispose()`，包括锁定请求仍在途的情况。

## 移动和飞行

```js
import { Walker, boxTerrain } from '@dreamcampus/engine/walker'

const terrain = boxTerrain({ height, contains, obstacles })
const player = new Walker({ terrain, spawn })
```

`spawn` 的坐标为 `{ x, z, yaw, pitch }`，可选 `foot` 指定所在楼层的脚面标高，或用 `altitude` 指定空中视点。长度用米，时间用秒，角度用弧度。每帧调用 `tick(dt, { forward, right, vertical, run })`。用 `go` 切换点位，`turn` 转头，`jump` 跳跃，`toggle` 尝试起降并返回是否成功。速度、眼高、步幅上限、飞行上限和步态可在构造时设置。

简单场地提供地面函数、校界和碰撞盒 `{ x, z, w, d, h, overhead }`。多层、旋转建筑等复杂场景可以直接实现以下接口。

| 查询 | 由学校提供的结果 |
| --- | --- |
| `height(x, z)` | 地表标高 |
| `contains(x, z, player)` | 当前能否进入该区域 |
| `level(x, z, from)` | 从当前脚面可到达的楼面标高，无支撑时返回负无穷 |
| `blocked(x, z, foot, airborne)` | 在该高度是否被挡住，起降时包含上方遮挡 |
| `roof(x, z)` | 该点地表与上方障碍的最高标高 |

可选的 `terrain.flightBlock(player)` 返回 `inside`、`overhead`、`landing` 或空值，分别表示室内、上方遮挡、落地受阻或允许起降。复杂楼门可在 `terrain.transition(player, x, z)` 中处理过门，接管本次位移后返回 true。导览路径确认可通行后通过 `player.relocate(x, z, foot)` 移动，保留跳跃高度。模型、校界、可达楼层和自动导览由学校维护。

### 校外漫游

从 `@dreamcampus/engine/walker` 导入 `campusBoundary`。给出按顺序排列的校界顶点、沿墙外扩距离和可选的校门街区。以下模型的普通围墙外可走 25 米，南门街区延伸至 50 米。

```js
const area = campusBoundary({
  outline: [[-60, -100], [60, -100], [60, 0], [-60, 0]],
  margin: 25,
  extensions: [[[-40, 0], [40, 0], [40, 50], [-40, 50]]],
})
```

`area.contains(x, z)` 取外扩校园和各街区的并集，`area.inside(x, z)` 仅查询原始校园，`area.bounds` 按左、右、上、下给出整片范围的包围盒。`area.atFence(x, z, radius)` 检查距原始校界是否在指定半径内，默认 0.32 米。校门开口、围墙高度、站立面与海岸线由学校按实际模型处理。步行、飞行、寻路与存档恢复要使用一致的边界数据。纹理和底图仍按制作时的世界坐标采样。

## 统一操作

| 操作 | 电脑 | 触屏 |
| --- | --- | --- |
| 走动、加速 | WASD 或方向键，按住 Shift 加速 | 左摇杆，推到底加速 |
| 环视、缩放 | 点击锁定后移动鼠标，受限窗口按住左键拖动。方括号键左右转，I 抬头、K 低头，滚轮或加减键缩放 | 单指滑动，双指缩放 |
| 跳跃、飞行 | 空格跳跃，F 起飞或降落，降落中再按 F 悬停 | 向上箭头跳跃，飞行按钮切换 |
| 空中升降 | E 或空格上升，Q 下降 | 长按上下箭头 |
| 切换视角 | V | 点互动栏的视角按钮 |
| 挥手、坐下或起身 | G、X | 点挥手或坐下图标 |
| 附近与全校聊天 | 联机时按 Enter 选择范围或发送，Esc 退出 | 点聊天图标 |
| 地图、拍照、界面、复位 | 由学校按需接入 M、P、H、R | 使用对应按钮 |

有楼层目录时 L 打开目录。开放交互的场景可用地面 E 互动，B 离开室内。搜索框输入、系统组合键和键盘聚焦按钮时的空格不会触发漫游动作。预览中单击或拖动画面后即可用键盘走动。左键拖动和触屏滑动使用同一灵敏度，只有触屏轻点才触发 `actions.tap`。

## 接入渲染循环

从 `@dreamcampus/engine/controls` 导入 `bindWalkToolbar`（标准工具栏）或 `createControls`（自定义面板）。二者共用事件和物理更新逻辑。传入画布和工具栏控件、玩家、缩放及渲染回调。跨场景时用 `getPlayer()` 获取当前玩家，地图和进出楼等动作通过 `actions` 接入。留影统一用 `capturePhoto(canvas, render, image, save, filename)`，由用户确认后下载。

- 每帧调用一次 `controls.tick(dt)`，它会调用玩家的 `tick`。不要再单独推进同一帧的玩家状态。
- 切点位或打开面板前用 `controls.clear()` 清理持续输入，切换玩家或调用 `go` 后用 `controls.syncFlight()` 更新起降按钮。
- 面板开关时调用 `controls.look.sync()`，使环视遵守 `canLook()`。用 `controls.zoom(factor)` 接入额外的缩放按钮。页面销毁时调用 `controls.dispose()`。

## 季节和天气

`@dreamcampus/engine/environment` 的 `reflectionPhase(env.climate)` 给缓存平面反射的学校使用。每帧更新环境后取一次值，和上次取景比较。它对云量、雨云、雨势、雪花、积雪和积水分档，首层薄水出现与完全干透都单独触发。镜头、门扇、季节和光源方向的变化仍由学校判断，地表材质始终用连续的气象值。

`@dreamcampus/engine/environment` 导出 `seasons`、`weatherNames` 和 `createEnvironment`。首次运行引擎测试前执行 `npm ci`，测试使用 Three.js，运行时由学校传入同一份渲染库。

```js
const env = createEnvironment(THREE, scene, { foliage, leaves, litter, heightAt, skyClock: clock, lamps })
env.set('autumn', 'rain')
// 在每次渲染前更新，dt 单位为秒
const animating = env.update(camera, dt, indoors)
```

- 季节为 spring、summer、autumn、winter。天气为 sunny、cloudy、rain、snow、after。初始化为夏晴。学校负责天光、地表湿度、固定水体和旧链接映射。只有 rain、snow 产生降水，after 表示雨停后。
- 可选的 foliage 为允许调色的独立树叶材质，夏季使用原色。leaves 和 litter 是学校筛选过的地表坐标数组，每项为米制 `[x,y,z]`。落点指物件中心正下方的铺面实高，四周预留 9 厘米。秋季显示全部落叶，其他季节只显示其中一部分。已有专用落叶模型的学校可只传杂物落点。
- litter 可在坐标后添加种类，例如 `[7.03,0,31.74,'receipt']`。支持撕下的练习纸（paper，默认）、小票（receipt）、压皱的包装（wrapper）和空瓶盖（cap）。形状与朝向由坐标确定。叶片和杂物各共用一个实体批次和一个接触影批次，湿度改变卷曲与光泽，积雪按整件覆盖。均不参与碰撞或寻路。
- 需要记录雨天鞋印时，可从同一入口导入 `createFootsteps(contact)`，与雪地共用步幅和落地判断。每帧调用 `update(player, dt)`，回调收到 `(x,z,yaw,side,foot)`，即鞋底中心、鞋尖朝向、左右脚（−1、1）及玩家当前脚面标高。地面支承、材质和携水量由学校判断。传送时调用 `reset()`，飞行或传入空玩家会中断步态。
- heightAt(x,z) 返回地表或遮挡物顶部的世界高度，默认地面为零。降水时每帧查询数千次，宜用空间索引。相机位置须为世界坐标。indoors 为 true 时隐藏全部降水，若已有屋顶高度数据可传 false 以保留窗外降水。切换场景时调用 `env.dispose()` 释放资源并恢复原色。
- `trees` 按 `[x, 地面标高, z, 树高, 冠半径]` 填写近景乔木。引擎只在给定位置生成枝干和梢叶，落叶和发芽沿这些枝梢发生。已有自建树冠时按下文传自有材质和梢点，同一棵树只用一种方式。
- `skyClock` 使用下文的太阳时钟。`lamps` 是灯头的米制世界坐标与光照范围列表，格式为 `[[x, z, 半径, 灯头标高], ...]`。夜间雨雪在灯束内染暖，远离灯具渐暗。没有灯位时只使用天空光。
- `env.climate.grass` 随换季渐变，冬为 −1、秋为 −0.45、夏为 0、春为 0.35，供各校按草种调整色调。碎纸和地面落叶遇雨加深、积雪时逐渐掩埋。需要给室外长椅、绿篱、屋顶等材质加挂雪时，在 `onBeforeCompile` 内调用本模块的 `snowOnTop(shader, snowUniform, strength)`。使用独立的 Lambert、Phong 或 Standard 材质，传入随 `climate.snow` 更新的 uniform，强度介于 0 和 1，默认 1。它按表面朝向和世界坐标分布薄雪，不判断上方遮挡，屋内及檐下材质需单独处理。

### 换季和降水动画

在需要随季节落叶的树木上单独使用材质，将它们传给 `deciduous`。该集合自动参与调色，常绿植物可不传。用 `crowns` 提供每棵落叶树的 `[x, 地面高度, z, 树高, 树冠半径, 枝梢坐标列表]`，单位为米。枝梢用世界坐标三元组或 Vector3，抽芽时以枝梢为叶柄的固定端。未提供枝梢的树只变化树冠覆盖率并按冠幅飘叶。引擎只为切季起点附近 38 米内的树冠生成动态叶片，最多 1400 片，合为一组实例绘制。

手动换季或切换天气调用 `env.transition(season, weather)`。约 8 秒内，树色、叶片覆盖率和地面散叶量逐步变化。树冠采用世界坐标分区，枝梢错开抽叶、落叶。投射阴影的落叶树沿用同一分区控制深度材质，已有自定义深度材质的模型由宿主处理。切到冬季先黄叶再飘落，回春时枝头抽芽。相同季节再次调用只换天气。首次定位、减少动态效果或需要立即定格时用 `env.set`。渲染前检查 `env.transitioning` 决定是否刷新阴影。每帧执行 `env.update` 并绘制当前帧，返回 true 表示需要下一帧。

秋天相邻树冠保留青黄到赭红的色差，换季结束后仍有零星叶片从附近枝头旋落。落到地面后短暂停留，再由固定的地面散叶表示堆积效果。转季中途改选另一季，已离枝的叶子继续下落。默认根据 `heightAt` 贴地，若降水遮挡场中包含树冠，请额外传入 `leafFloor(x,z)` 返回该处地面标高。暂停动态时步长传 0。

雨丝随阵风改变斜率，近处雨滴接触高度场后沿短抛物线溅起。雪片大小、下落速度与摆动相位分别取样。高度场无法精确表示每根枝条、玻璃和多层挑檐，积雪分布、路面反射和水纹由宿主按场地材质处理。

用 `@dreamcampus/engine/environment` 的 `rainOnGlass(shader, clock.uniforms)` 为外窗接入雨珠。在片元着色器调用 `campusGlassDrop(mm, aa)`，传入窗面坐标（毫米，向上为正）和半个像素在玻璃上的覆盖半径（毫米，正数）。返回的四个分量分别为滴心相对坐标 xy、覆盖率和凸度。附着、积水、断续下滑的时间由天空时钟提供，雨停后保留各校材质原有的静态水痕。室内隔断、门和有遮挡的窗格不应接入。

在 `@dreamcampus/engine/environment` 导入 `createSnowTracks`，每个漫游实例用 `const tracks = createSnowTracks(T)` 建一份。给室外地表着色器调用一次 `tracks.bind(shader)`，在计算完屋檐遮挡和局部积雪后用 `cover = campusPressedSnow(worldXZ, cover)` 压实脚下的雪。坐标使用以米为单位的世界坐标，裸露路面不会印上鞋底。

每帧在环境更新之后调用 `tracks.update(walker, dt, env.climate.snow, site)`。室内和遮挡处传 `null` 代替行走者，`site` 可传校区对象，切换时清空旧记录。脚步根据行走距离左右交替，跳跃着陆时双脚同时落地。最多保留最近 18 个鞋印，约 38 秒后被新雪覆盖，暂停动画时以 `dt = 0` 保留痕迹。只改变积雪覆盖率，不改变碰撞高度。

天气渐变约 5 秒。雨云先变厚，约 0.6 秒后开始落雨，收雨时云底晚于末几滴雨变亮。将同一份 `skyClock` 传给每个场景，`env.update` 会按当前场景同步云色。玻璃水痕、积水和飞溅仍由实际雨势驱动。每帧调用 `env.update` 后，将 `env.climate` 的 cloud（云量）、wet（湿度）、snow（积雪）、rainCloud（雨云厚度）、rain（雨势）和 flakes（飘雪）用于场地着色与光照，各项范围为 0 至 1。学校可用 `env.changingWeather` 判断天气过渡是否结束，结束帧也要应用最终值。先转阴再降水，路面稍后湿润或积雪，转晴时先停雨雪。旧链接的额外参数 damp 对应晴天、湿度 0.5，不列入通用菜单。过渡途中再次切换会从当前值继续。

雪转晴或转阴时，积雪先变薄，裸露的地面短暂变湿，随后晾干。湿度取决于切换时的雪量。切换中途再次选择天气会保留当时的水膜。春冬过渡时，按枝条位置错开抽叶和落叶的时间，树冠与投影同步。

## 走时与帧率

`createCampusCycle` 组合三种计时。前台活动 1 秒对应校园 2 分钟，720 秒循环一天。暂停、页面隐藏、地图与留影预览期间不计时。手动调时和带时刻的链接暂停，普通漫游自动开始。系统开启减少动态时默认静止，可主动恢复。

| `@dreamcampus/engine/timing` | 用途 |
| --- | --- |
| `createDayClock(hour)` | 按经过的真实毫秒计算太阳时，周期秒数由 `daySeconds` 提供 |
| `createFrameTimer(maxStep)` | 给走路与碰撞提供限幅的秒数，默认不超过 0.12 秒 |
| `createRenderTimer()` | 静止时按目标帧率重画。可强制响应输入，超时只绘制一帧 |

每帧先调用一次 `cycle.frame(now)`，控制器使用返回的 `dt`。处理输入后调用 `cycle.renderStep(now, { fps: 20, force: dirty })`。返回 `null` 时可跳过绘制，返回 0 时也要画。给环境的步长上限是 0.3 秒，拍照、反射和同一帧补绘时传 0。页面挂起会清除三种计时基准，恢复首帧不会补算后台停留时间。

构建后运行 `node scripts/check-time.mjs /项目路径/学校目录`，从成品界面核对完整一天、长帧、暂停、后台恢复、定时链接和减少动态。

## 太阳、流云与昼夜

`@dreamcampus/engine/sky` 导出 `createSkyClock` 和 `skyShader`。根据学校纬度和各季代表性太阳赤纬估算当地太阳时。默认以 +X 为东，可用 `north` 输入从 −Z 朝 +X 顺时针量到的北向角度。南半球按当地季节计算昼长。星空为程序生成，月亮在太阳对侧，未模拟具体日期的星历、月相或实时气象。

- `clock.set(hour)` 直接定位，`clock.seek(hour)` 顺时过渡约 4 到 11 秒，按季节在日出日落时放慢。十进制小时 7.4 对应 07:24。两者都会停止自动循环，设置 `clock.playing = true` 后从此刻继续。初次打开指定时刻、复拍入口或启用系统「减少动态」时，由学校关闭自动走时。换季时太阳轨迹用 8 秒衔接，初次加载或零步长切季直接应用。手动固定时刻后，云层仍可随风移动。
- `clock.setCloudMap` 用本地天空图片生成一份低分辨率采样图，也可直接传四通道 ImageData。日月位置的两层云量决定 `clock.beam`，将其乘在方向光强度上即可，阴雨天宿主已减光时该值回到 1。静止时也要更新亮度，但无须仅因云层移动重绘几何阴影。`clock.occupancy` 供教学楼夜间按房间熄灯，22 点后逐渐下降，凌晨保留约 8%，清晨再恢复。路灯和正在游览的房间单独控制。
- 将同一个 `clock` 作为 `skyClock` 传给 `createEnvironment`，环境会把云影绑定到现有的 Lambert、Phong 与 Standard 材质。云底按 960 米估计，在一张 25 × 25 的单通道贴图中记录各处与中心的日照差值。路面、树冠和立面沿太阳方向投影到同一片云，天空和反光也随观察点改变。该投影只调节直射光，使用一个额外的纹理单元。完全阴天和夜间不叠加阴影。共享同一时钟的场景释放后回收贴图。
- `clock.direction` 为太阳方向单位向量，`azimuth` 和 `elevation` 为弧度。学校按日照系数 `daylight`、晨昏余光 `blueHour` 和低角度暖光 `warm` 调整光源、雾、室内照明与路灯。太阳低于地平线时，方向光反向模拟月光。
- 为天空材质合入 `clock.uniforms`，再传入天空贴图 sky、地平线颜色 horizon、azimuth、elevation、warm 和云量。将 `skyShader('cloud')` 拼入片元着色器，调用 `skyRadiance(normalize(dir))` 得到线性 RGB。不同渲染管线各自处理色彩转换。云底沿风向平移，靠近天顶时视角变化更快，两片云场渐变交接。附加的阴天贴图可调用 `campusCloudBank(texture, normalize(dir))` 跟随同一片云场。厚云遮挡日月星光，低空日轮按地平线逐渐遮挡，月面灰斑是示意纹理。
- 播放中改用系统「减少动态」时，可调用 `clock.finish()` 直接完成正在进行的时间和太阳赤纬过渡并停止自动循环。随后对当前季节与天气调用 `env.set`，避免过渡停在半途。
