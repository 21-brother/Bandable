# 乐队有谱独立前端 · Bandable Web

本地自测包，未签名。仅供自己的飞牛设备手动安装。选择匹配 CPU 的 x64 或 ARM64 文件。应用 ID 为 bandableweb，使用 HTTP 18376，和后端 riffroom（18377）可分别启停、覆盖升级与卸载。应用不需要曲库目录、后端账号、Cloudflare 令牌或 Node 环境。不要把 18376 直接映射到公网。

## 安装与试运行

1. 在应用中心手动安装前端 FPK，启动前端。访问 http://192.168.1.10:18376/healthz 应显示 bandable-web。IP 按实际设备替换。如 18376 已被其他服务使用，先解决端口冲突。
2. 飞牛桌面图标进入 /lan 的 HTTP 预览。完整功能需要从后端允许的 HTTPS 网页地址打开。不要在 HTTP 预览中输密码。
3. 在 Lucky 为 bandable.example.com 单独配置 HTTPS 反代，证书须覆盖此主机名。将站点所有路径转发给反代可达的前端 HTTP 地址，如 http://192.168.1.20:18376 或 http://192.168.1.10:18376。保留完整路径及查询参数，包含 /api/config。原有 API 域名仍指向 18377，保持原有配置。不要将网页的 /api/config 发给后端。
4. 建议先只在内网测试。Lucky 在内网 443 监听时，将内网 DNS 的 bandable.example.com 解析到 Lucky 的内网 IP，公网 DNS 和 Workers 暂时保持不变。确认内网的 A 和 AAAA 均不会意外指向 Cloudflare，留意浏览器加密 DNS、VPN 与缓存。用 https://bandable.example.com/lan 登录。若后端已允许 https://bandable.example.com 则无需更改后端。访问同域名 /release.json 确认 target 为 fnos。
5. 若要内网首页也绕开公网回环，可在内网 DNS 将 bandable-api.example.com 指向可响应此域名的 Lucky 内网 IP，或将仅内网使用的前端的两个 API 配置均填为内网 HTTPS API。局域网外的用户不能使用私网地址。

## 端口与配置

- 普通入口 / 默认直连 https://bandable-api.example.com:16666，内网入口 /lan 默认直连 https://bandable-lan.example.com:16666。可在飞牛前端应用设置中分别更换，只填 HTTPS 源地址，省略默认的 443 端口，不加路径。保存后重启前端，刷新浏览器。保留同站点的域名有利于登录 Cookie 正常发送。
- 如果前端只能使用 16666 等非默认 HTTPS 端口，访问地址需要带端口，例如 https://bandable.example.com:16666/lan。后端应用设置的网页地址也必须同步改成 https://bandable.example.com:16666 并重启。当前后端仅允许一个网页来源，原来无端口的 Workers 页面届时无法直连该后端。公网继续保留 Cloudflare 代理时，不能依靠该记录直连自建 16666。
- 若决定让公网改为直连飞牛，要另外确认可用公网端口、HTTPS、反代及 DNS。建议先验证内网，不要提前删除 Workers。撤销内网 DNS 覆盖即可恢复原来的解析。如果更改过后端网页地址，也需恢复它。
- 前端只提供网页和连接配置，账号、曲库与监控仍在后端。后端流量统计不含前端文件。前端升级时直接覆盖同应用的 FPK，旧页面可刷新重新获取资源。
