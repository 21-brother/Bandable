# 乐队有谱 · Bandable · 网页和地址发现

网页由 Cloudflare 托管。网页先读取一次同源 `GET /api/config`，之后浏览器直接请求独立 API。Worker 无需网关密钥、VPC 或 Tunnel，代码没有转发逻辑。只允许在正式网页使用线上地址发现。

| 项目 | 配置 |
|---|---|
| Worker | riffroom |
| 网页及路由 | https://bandable.example.com 与 `bandable.example.com/*` |
| API 域名 | https://bandable-api.example.com:16666，仅 DNS，不能设置 Worker 路由 |
| 飞牛允许的网页 | https://bandable.example.com |
| 内网入口 | https://bandable.example.com/lan |
| 内网 API | https://bandable-lan.example.com:16666 |

发布前需将新域名的网页路由绑定到现有 Worker。域名改变后，原域名下的本机曲谱、访客精校、录音和浏览器偏好不会自动迁移。请在切换前导出需要保留的本机内容。

## 公网与内网

首页使用 `BACKEND_ORIGIN`。在同一网页域名打开 `/lan` 时，前端只读取 `GET /api/config?backend=lan`，使用 `LAN_BACKEND_ORIGIN`。每个标签页独立选线。连接失败时可手动切换或重新连接，不会自动改用其他服务器。设置中可以在新窗口打开另一条线路。两种入口均需能访问 Cloudflare 网页。

将内网 API 域名解析到局域网反代地址。若路由器拦截公网 DNS 返回的私网地址，在路由器上为该域名单独配置本地解析。两个域名使用相同的 HTTPS 反代规则和同一飞牛服务。可访问内网地址的设备打开 `/lan`，按需允许浏览器访问本地网络。两个域名的登录状态独立，可用同一账号分别登录。内网邀请默认保留 `/lan`，可勾选公网链接邀请外网成员，房间号不变。音频仍由 WebRTC 协商。

网页和两个 API 域名同站且均使用 HTTPS。登录 Cookie 由 API 提供，限 API 主机、HttpOnly、Secure、SameSite=Strict。跨站部署需另行设计登录。反代需要提供有效证书，保留 `/api/v1/`，允许 OPTIONS 和 POST。详细设置见飞牛安装说明。

## 独立部署

同时配置两条线路可用 `node worker/setup.mjs https://app.example.com https://api.example.com example.com https://lan.example.com:16666`。省略最后一个参数会清除内网地址。

发布包已带上述域名。更换域名时先在包根目录运行 `node worker/setup.mjs https://app.example.com https://api.example.com example.com`，并同步修改飞牛设置和 DNS。部署前核对 Worker 名及账户。在有授权的部署机使用 Node 24，运行 `npm install`、`npm run verify`、`npm run deploy`。Wrangler 仅用于部署。部署完毕可退出授权并清理部署机临时依赖。线上服务和飞牛均不需要安装 Wrangler。

## 本机

项目源码运行 `npm start`，本机网页和本机后端共用端口 18376。独立前端包运行 `node frontend.mjs`，可预览曲库和本地读谱。线上飞牛仅允许已设置的网页来源，预览页面默认无法连接线上账户。

## 精校曲谱


1. 在可播放的 Guitar Pro 或 MusicXML 曲谱中打开「精校」。按原调校对段落、调性与和弦的起止拍，再点「保存精校」。PDF 仅供阅读。
2. 原谱和精校数据独立保存。客户端按原谱内容计算 SHA-256，改文件名不影响匹配。原谱内容改变后需要重新校对。打开匹配的精校谱会跳过和弦、调性、旋律、段落分析和 AI 推理。未经校对的曲谱仍会自动分析。
3. 访客保存在当前浏览器，登录后保存到个人账号。个人精校仅上传扩展数据。另一台设备用同一账号打开相同原谱即可读取。访客数据请先导出，登录后手动导入。
4. 「下载」保留原谱字节。「精校」里的「导出 JSON」另存 .bandable.json，文件不含原谱。换设备后打开原谱，点击「精校 → 导入 JSON」，确认后保存。大小上限为 4 MiB。导入会核对摘要、小节数、时长和拍位。
5. 公开歌单仅分享曲谱和曲序，更新歌单也不会分享精校。添加到乐队曲库时会复制当前账号已保存的精校，后续个人修改不会同步到乐队。乐队创建者和曲谱添加者能修改乐队精校。排练室共享需由房主确认，成员使用房间内同一份标注。
6. 每个范围只保留一份当前标注。「恢复自动分析」会删除对应范围的精校数据。需要保留时请先导出。旧版打包谱和历史记录均不支持。
