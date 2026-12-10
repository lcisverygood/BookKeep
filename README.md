# 家庭账本

给爸妈用的记账工具。**手机装 APK、电脑装 exe，都是真正的软件**（不是网页 shortcut），两台手机 + 电脑数据实时同步，国内网络直连可用、无需代理。网页版作为应急通道保留。

**三端**：
- 📱 **安卓手机**：`家庭账本.apk`（Capacitor 打包，装到爸妈手机）
- 🖥️ **Windows 电脑**：`家庭账本安装包.exe`（Electron 打包，双击安装）
- 🌐 **网页版**：打开网址即用，应急备用

**技术栈**：腾讯云开发 CloudBase（HTTP 云函数 + PostgreSQL + 静态网站托管）；安卓端 Capacitor 8，电脑端 Electron 45。免费体验版，记账用量远低于配额。

## 已部署的线上信息

| 项目 | 值 |
|---|---|
| **全家访问网址** | https://uninterested-quail-d3c464e91c55c-1333907607.tcloudbaseapp.com/ |
| **家庭访问码** | `jiabenzb2026`（已内置在 App 里，家人无需填写） |
| **环境 ID** | `uninterested-quail-d3c464e91c55c` |
| **环境到期** | 2027-06-10（免费版，到期前 1 个月可 0 元续 6 个月） |
| **API 域名** | `uninterested-quail-d3c464e91c55c-1333907607.ap-shanghai.app.tcloudbase.com`（前端已内置，无需手动填） |
| **地域** | 上海（ap-shanghai） |

> **推荐用法（软件版）**：把 `家庭账本.apk` 发到爸妈手机安装，`家庭账本安装包.exe` 在你电脑安装。装好后打开就是独立 App，**不用填任何配置**——API 地址和访问码都已内置。网页版仅作应急备用。
>
> 安装包放在 `public/downloads/`，也已部署到线上（见「二、安装」）。每次发新版，App 启动会自动提示下载更新。

---

## 一、它是怎么工作的

- **一份数据**：所有账目存在云端 PostgreSQL，手机和电脑打开都是同一份。
- **追加事件日志**：每笔账是一条不可变事件（带设备 ID + 本地序号）。两台手机同时记账互不覆盖；服务端按 eventId 幂等去重。
- **离线可记**：没网时先存浏览器 IndexedDB，联网自动补传。
- **作废留痕**：删除账目是追加一条作废事件，原记录保留但不计入统计。

## 二、安装（发给家人照着做）

### 安卓手机（爸妈的手机）

1. 把 `家庭账本.apk` 发到手机（微信文件传输助手、QQ、数据线都行）。
2. 点开 APK 安装。系统若提示「禁止安装未知来源应用」，按提示去 **设置 → 安全 → 允许安装未知应用**，给文件管理器/浏览器授权后再装。
3. 装好后桌面出现「家庭账本」图标，点开即用，无需登录或填配置。
4. 也可让手机浏览器打开线上网址，下载 `家庭账本.apk`（网址见上表 `downloads/家庭账本.apk`）。

> 更新：App 启动时会自动检查版本，发现新版弹窗提示，点「立即下载」装新 APK 即可。账目在云端，重装不丢数据。

### Windows 电脑

1. 双击 `家庭账本安装包.exe`，一路下一步完成安装（可选安装目录）。
2. 桌面和开始菜单出现「家庭账本」快捷方式，双击打开。
3. 电脑端自动显示完整报表（分类占比、月度趋势、成员对比、明细筛选、CSV 导出）。

> 电脑端是 Electron 外壳直接加载线上站点，功能更新**不用重装 exe**——网页更新后下次打开就是新版。只有外壳本身改动才需要重装。

### 日常使用

1. 打开 App 直接记账（访问码已内置，什么都不用填）。
2. 首页大金额输入 + 分类快选，选成员（爸爸/妈妈），点记账。
3. 手机展示今日/本月小计、最近记录；电脑展示完整报表。数据自动同步。

## 三、重新部署（改了代码之后）

⚠️ **中文路径坑**：项目文件夹叫「记账软件」，Node 22 下 `npm install` 会因 esbuild 二进制启动失败而报错。已建好英文通道 `C:\ledger-build`（junction 指向本目录），**所有命令都在 `/c/ledger-build` 下执行**。新机器先运行 `setup-link.cmd` 创建这个通道。

```bash
cd /c/ledger-build

# 1. 改了云函数 api/index.js → 重新部署云函数
tcb fn deploy api --httpFn --force

# 2. 改了 public/ 下的前端 → 重新部署静态站
tcb hosting deploy public -e uninterested-quail-d3c464e91c55c

# 3. 改了表结构 schema-pg.sql → 手工执行 SQL（一次一条）
tcb db execute --sql "ALTER TABLE events ADD COLUMN xxx TEXT"

# 4. 改了前端 public/ → 重新打三端安装包（改前先升 public/version.json 的版本号）
npm run icons          # 若改了图标
npm run apk:build      # 打安卓 APK（见下方说明）
npm run desktop:build  # 打 Windows exe
cp "dist-electron/家庭账本 Setup 1.0.0.exe" "public/downloads/家庭账本安装包.exe"
tcb hosting deploy public -e uninterested-quail-d3c464e91c55c
```

HTTP 网关路由 `/api → api 云函数` 已配置好，通常不用动。查看：`tcb gateway route list`。

### 打包安装包的坑（本机实测）

- **APK**：Windows + Gradle 对中文路径和 JDK 21 的 `androidJdkImage`(jlink) 处理有问题。可靠做法是：把 `android/` 复制到纯英文目录 `C:\ledger-android-build`，用 **JDK 17** 跑 Gradle。本机已验证的命令：
  ```bash
  cd /c/ledger-android-build
  JAVA_HOME="D:/develop/jdk/jdk17" ANDROID_HOME="C:/Users/liaocan/AppData/Local/Android/Sdk" \
    "D:/develop/jdk/jdk17/bin/java.exe" -classpath "gradle/wrapper/gradle-wrapper.jar" \
    org.gradle.wrapper.GradleWrapperMain assembleRelease --no-daemon
  ```
  产物在 `app/build/outputs/apk/release/app-release.apk`。note: 每次改了前端，先在 `/c/ledger-build` 跑 `npx cap sync android` 再复制 android 目录到英文路径。
- **exe**：`electron-builder` 清理旧产物时若超过 50 个文件会被安全策略拦截。发版前先把 `dist-electron/` 移走或删掉，再 `npx electron-builder --win --x64`。偶尔下载 NSIS 资源遇到 502，重试即可。
- **图标**：`scripts/gen-icons.mjs` 用 sharp 从 `public/icon.svg` 生成两端图标，改图标后跑 `npm run icons`。

> Git Bash 下配路由时 `/api` 会被 MSYS 错误转成 Windows 路径，需加 `MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'`。

## 四、数据备份

`scripts/backup.mjs` 每月导出全量数据：走云函数分页拉取所有事件，存 JSON + 可读 CSV 到 `backups/YYYY-MM/`。

```bash
cd /c/ledger-build
node scripts/backup.mjs --api https://uninterested-quail-d3c464e91c55c-1333907607.ap-shanghai.app.tcloudbase.com --code jiabenzb2026
```

Windows 任务计划程序可设为每月 1 日运行。**关键：账目数据不要只存在云上**，本地留一份。环境到期未续会被销毁，有备份就能随时恢复。

从备份恢复：建表后用云函数的 `/api/push` 逐批把 JSON 里的事件重新提交即可（幂等，重复提交不会重复记账）。

## 五、免费额度与续期

免费体验版：每月 3000 资源点，记账用量（少量 PG 查询 + 静态 CDN）远用不完。

- 有效期 6 个月（本环境到 2027-06-10），**不支持自动续费**。
- 到期前 1 个月内可手动 0 元续 6 个月（需在控制台完成社交分享任务），活动当前有效期至 2026-12-30，**届时政策以腾讯官方为准**。
- 不续期 → 停服隔离 → 环境销毁、数据不可找回。务必靠备份脚本兜底。
- 不想每年折腾：个人版首购 4.9 元，之后 19.9 元/月；年卡活动价 99 元。升级后不能降回体验版。

## 六、常见问题

**Q：国内打开慢/打不开？**
A：CloudBase 静态托管走国内 CDN，默认域名可直连（已实测 HTTP 200，无需代理）。若某网络环境异常，换网络或稍后重试。

**Q：手机和电脑数据不一样？**
A：下拉刷新。同步是增量的，断网时本地先记，联网自动补传。

**Q：想改访问码？**
A：访问码已内置在前端 `public/js/api.js` 的 `DEFAULT_FAMILY_CODE` 和云函数的 `FAMILY_CODE`（在 `cloudbaserc.json` 的 envVariables 里）。**两处要改成一样**，然后重新部署云函数（`tcb fn deploy api --httpFn --force`）和前端（`tcb hosting deploy public -e <envId>`）。API Key（CLOUDBASE_APIKEY）也在 cloudbaserc.json 里，别泄露。

**Q：网址太长记不住？**
A：不用记。手机「添加到主屏幕」、电脑「安装应用/固定到任务栏」后，每次点图标即可。若确实需要短网址，得绑定自己的已备案域名 + SSL 证书（CloudBase 默认域名无法自定义）。

**Q：云函数改了没生效？**
A：确认重新部署了；函数有冷启动，第一次打开稍慢。看日志：控制台云函数详情。

**Q：API Key 泄露了？**
A：控制台或用 `tcb api tcb DeleteApiKey` 删除旧 Key，创建新的写回 `cloudbaserc.json`，重新部署云函数。

## 七、项目结构

```
├── public/                    # 前端（部署到静态托管，也是三端共用代码）
│   ├── index.html
│   ├── css/style.css
│   ├── js/app.js / api.js / store.js / update.js
│   ├── manifest.json / icon.svg / sw.js
│   ├── version.json           # 版本号（发版时递增，驱动自动更新提示）
│   └── downloads/             # 安装包（APK / exe）
├── android/                   # Capacitor 安卓原生项目（打 APK）
├── electron/
│   ├── main.cjs               # Electron 主进程：加载线上站点
│   └── icon.png
├── capacitor.config.json      # Capacitor 配置
├── cloudfunctions/api/
│   ├── index.js               # HTTP 云函数：同步、鉴权、CSV 导出
│   ├── package.json
│   └── scf_bootstrap
├── schema-pg.sql               # PostgreSQL 建表语句
├── cloudbaserc.json            # CloudBase 部署配置（含 API Key，勿提交）
├── scripts/backup.mjs          # 月度备份
├── scripts/gen-icons.mjs       # 从 icon.svg 生成两端图标
├── scripts/test-logic.mjs      # 核心逻辑自测
├── setup-link.cmd              # 创建英文路径通道
└── wrangler.toml / src/worker.js # 旧的 Cloudflare 版本（保留备查，当前未用）
```
