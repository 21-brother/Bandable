# 乐队有谱 · RiffRoom

浏览器读谱、分轨练习与乐队排练平台。网页由 Cloudflare 托管，浏览器读取连接配置后，直接访问飞牛 API。源码中的 `/` 使用公网线路，`/lan` 使用局域网线路。

## 本机开发

使用 Node.js 24，在项目根目录执行以下命令。

```sh
npm ci
npm test
npm start
```

访问 [本机预览](http://127.0.0.1:18376/)。开发模式下网页和测试后端共用端口，数据保存在 `work/`。需要独立预览前端时运行 `npm run frontend`。

## 源码与测试

0.6.0 开始，SQLite 保存账号、精校数据和文件索引。上传的乐谱及乐队录音默认存放在数据库旁的 `storage/`，可用 `RIFFROOM_STORAGE` 指定独立媒体根目录。首次运行前请停服备份。注册默认使用一次性图片验证码，可配置 `RIFFROOM_TURNSTILE_SITE` 和 `RIFFROOM_TURNSTILE_SECRET` 切换到 Turnstile。飞牛安装、迁移与恢复见 [操作说明](tools/fnos/飞牛安装说明.md)。

- `web/` 包含曲谱渲染、和弦与调性分析、练习和排练室界面。
- `api.mjs`、`rooms.mjs`、`hub.mjs` 提供飞牛后端服务。
- `worker/` 提供浏览器直连所需的地址配置。
- `test/` 包含读谱、音频、排练室、乐队、曲谱精校、连接配置和跨域测试。

运行 `npm run build:frontend` 可生成独立前端压缩包。依赖、构建产物、数据库、密钥和本地运行文件均不应提交。

## 测试和构建

运行 `npm test` 检查前后端。运行 `npm run build:frontend` 生成网页构建产物。公开仓库未配置自动部署。

