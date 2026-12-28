# 造梦校园引擎 · DreamCampus Engine

> 造梦校园，把记忆里的校园，变成你梦想中的世界。

这个仓库只维护通用运行库、智能体工具、选校大厅和联机服务。学校名单、校园代码、照片、模型和存档由独立项目管理。引擎没有默认学校。

## 开源许可

引擎源码、命令行工具、联机服务和文档采用 [Apache License 2.0](LICENSE)。独立校园项目的代码、照片、模型与存档不在本仓库的授权范围内。

天空贴图采用 CC0，手写字体子集采用 SIL Open Font License 1.1。来源和署名见 [NOTICE](NOTICE)。引擎 ZIP 和新建学校模板生成的离线网页均附带引擎许可与声明。

## 使用方式

已有校园项目直接进入项目根目录，用 `./dreamcampus info` 确认引擎路径。新项目准备 Node.js 24 和 npm，在引擎根目录执行以下命令。

```sh
./dreamcampus init ../校园项目
cd ../校园项目
./dreamcampus schools
```

新目录中的 `schools.json` 是空数组。需要建校时在项目中执行 `./dreamcampus create 学校ID "校名"`，将学校 ID 替换为小写英文标识。生成的场地只有地面、环境与出生点。智能体按资料在 `schools/学校ID/src/campus.plan.json` 中建造校园。`./dreamcampus verify 学校ID` 会构建离线网页，实测通行并截图。截图需要支持 WebGL 2 的 Chrome，联机另需 Go 1.26 或更高版本。

Windows 在引擎根目录使用 `node cli/dreamcampus.mjs`，在项目根目录使用 `node scripts/dreamcampus.mjs`。从引擎目录直接执行建校会被拒绝。

## 一份源码，多个学校

项目根目录的 `package.json` 以 npm `file:` 依赖指向此仓库的 `engine/`。安装后所有学校从同一个链接解析 `@dreamcampus/engine`。学校保留各自的 Three.js 和构建依赖。重新构建即可使用最新源码，已交付的离线网页不随源码改变。版本号和锁文件不能冻结本地源码，复现历史画面须检出当时的两个仓库提交。

换机后保持两仓库的相对位置，在项目根目录执行 `npm ci`。迁移引擎时，可以设置 `DREAMCAMPUS_HOME` 为新的引擎仓库绝对路径，然后在项目根目录执行 `./dreamcampus upgrade` 更新统一链接与锁文件。用 `./dreamcampus check` 核对所有学校的实际解析路径。

## 开发入口

| 用途 | 位置 |
| --- | --- |
| 交给智能体 | [DreamCampus Skill](.agents/skills/dreamcampus/SKILL.md) · [命令与验收](docs/智能体开发.md) |
| 创建校园 | [校园建造](engine/docs/校园建造.md) · [导入 GLB](engine/docs/模型接入.md) · [环境配置](engine/docs/环境接入.md) |
| 接入引擎 | [模块说明](engine/README.md) · [学校接入](docs/学校接入指南.md) · [接口](engine/使用说明.md) |
| 大厅与服务 | [联机服务](docs/联机服务.md) · [协议](server/联机协议.md) |

## 从源码测试与分发

以下命令适用于完整 Git 仓库。打包工具从当前提交生成 `dreamcampus-engine-版本.zip`，只包含引擎、通用工具和文档，排除测试数据和项目。已有文件不会被覆盖，可传入新文件名。

```sh
npm --prefix engine ci
DREAMCAMPUS_BROWSER_TEST=1 npm --prefix engine test
node --test cli/*.test.mjs
(cd server && go test ./...)
node cli/export-engine.mjs
```
