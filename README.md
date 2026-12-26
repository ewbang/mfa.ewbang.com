# 多因素身份验证 MFA 在线工具

一个纯前端、零后端的 TOTP 验证码生成器。粘贴 Base32 密钥、`otpauth://` 链接，或直接上传 / 粘贴二维码截图，即可在本机浏览器里算出动态验证码，密钥全程不出本地。界面支持中英文切换。

在线使用：<https://mfa.ewbang.com/>

---

## 为什么用它

- **不用装 App**：临时在陌生电脑上登录、或被锁在账号外时，打开网页就能取码。
- **密钥不上传**：所有计算基于浏览器 WebCrypto 完成，没有服务器接口，没有账号体系。
- **与主流验证器互通**：标准 RFC 6238 TOTP，兼容 Google Authenticator、Microsoft Authenticator、1Password、Bitwarden、Aegis 等。
- **支持迁移**：内置 JSON 备份的导入 / 导出，换设备不会丢密钥。

## 功能

| 能力 | 说明 |
| --- | --- |
| 三种输入方式 | Base32 密钥、`otpauth://totp/...` 链接、二维码图片（上传或 `Ctrl` + `V` 粘贴截图） |
| 参数自动识别 | 从 otpauth 链接解析 `issuer` / `label` / `period` / `digits` / `algorithm`，缺失或超出范围时回落 30 秒 / 6 位 / SHA-1 |
| 算法与位数 | HMAC-SHA-1、SHA-256、SHA-512；6 位或 8 位验证码；周期 1–600 秒 |
| 计算时间 | 页面顶部每秒显示本机日期、时间和 UTC 偏移。展开后可查看 UTC 时间和 Unix 时间戳。页面不联网校时。 |
| 实时倒计时 | 环形进度 + 末 5 秒警示色，避免用即将过期的码 |
| 本机账号列表 | 本地记住多个账号，支持行内复制、点击铅笔图标分别修改平台名称和账号名称、删除（弹窗二次确认）、行内独立倒计时 |
| 扫码添加 | 点击当前验证码或本地账号复制按钮右侧的二维码图标，二维码优先使用本地保存的账号名称和平台名称。扫码前可以修改这两个字段，修改只对本次二维码生效。二维码在本机生成，包含完整密钥，请勿分享或截图。 |
| 一键复制 | 主面板复制按钮，以及列表每一行的复制图标（仅该图标闪现对勾反馈） |
| 备份与恢复 | 导出 JSON / CSV、复制 otpauth 链接、导入 JSON（合并或覆盖，自动去重并跳过非法记录） |
| 手动保存 | 输入有效密钥后点击「保存到本地」，只保存当前账号，不改变自动保存偏好。重复点击不会新增相同账号。 |
| 隐私开关 | 「记住这台设备」首次使用默认勾选。取消后不再自动保存新密钥，刷新页面后保留选择。 |
| 可访问性 | 键盘可达、`aria-live` 播报验证码、焦点管理、`prefers-reduced-motion` 降级 |
| 中英文切换 | 语言按钮切换 `zh` / `en`，同步 `lang` 与标题、描述等元信息，选择记在本机 |

## 三步拿到验证码

输入框为空时显示不可复制的界面示例。输入有效密钥后，示例将替换为实时验证码。

1. 在「密钥或链接」里粘贴 Base32 密钥或 otpauth 链接；也可以点「上传二维码图片」，或直接 `Ctrl` + `V` 粘贴截图。
2. 「当前验证码」立刻显示 6 位（或 8 位）验证码，圆环走完即自动刷新。
3. 点「复制验证码」粘贴到目标网站即可。勾选「记住这台设备」后，可在「本地账号」列表中复制验证码。

## 支持的输入格式

```text
# 1. 纯密钥（Base32，空格和连字符会被忽略，大小写不敏感；其他非法字符会报错）
JBSWY3DPEHPK3PXP

# 2. otpauth 链接
otpauth://totp/GitHub:dev@example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub&period=30&digits=6&algorithm=SHA1

# 3. 二维码图片：包含上述 otpauth 链接的 PNG / JPG / WebP 截图
```

## 数据与隐私

- 验证码由 `crypto.subtle` 在本机计算，页面**没有任何上传接口**；只有首次使用二维码识别时才会按需请求 jsQR（带 SRI 校验）。
- 记住的账号存在 `localStorage` 的 `mfaTotpAccounts` 键下；解析失败时原文会备份到 `mfaTotpAccounts__backup` 并提示，不会静默清空。
- 「记住这台设备」的开关状态存在 `mfaTotpRememberDevice`；关掉后只是不再写入新密钥，已保存的账号不会被自动删除。
- 点击「清空本地记录」会二次确认，确认后彻底移除。
- 正式域名 mfa.ewbang.com 加载 51.LA 统计脚本，本地预览不加载；二维码解码库 jsQR 仅在首次识别二维码时从 jsDelivr 按需加载，不阻塞首屏，也不影响手动输入。

> 安全提示：公共电脑上用完请清空记录并关闭「记住这台设备」。验证码等同于密码的第二半，不要截图外发。

## 导出与导入

「导出备份」菜单提供前三项操作，旁边的「导入备份」按钮用于恢复账号。

- **JSON**：`mfa-secrets-YYYYMMDD-HHmm.json`，含 `name` / `customName` / `issuer` / `label` / `secret` / `algorithm` / `digits` / `period` / `manual` / `otpauth`。
- **CSV**：便于导入表格或密码管理器。
- **复制 otpauth 链接**：把所有账号拼成多行链接，可直接粘进其他验证器批量导入。
- **导入备份**：读取 JSON（顶层数组或 `{ accounts: [...] }` 均可），弹窗里可选「合并」或「覆盖」，并展示新增 / 重复 / 无效条数。

导入时会做去重（`issuer|label|secret`）与校验：非法 Base32、缺失密钥的记录会被跳过而不是写坏数据。

## 多语言

页面默认语言按「URL 参数 → 上次选择 → 浏览器语言 → 中文」的顺序决定：`?lang=en` 可直接分享英文版，`?lang=zh` 回到中文；用户点语言按钮后会记住选择并写回地址栏，方便复制分享。

- 文案集中在 `static/js/i18n.js`：HTML 用 `data-i18n` / `data-i18n-html` / `data-i18n-attr` 打标，脚本用 `window.I18N.t('key', {n: 3})` 取词；字典缺键时回退中文，再缺则返回键名，便于发现漏翻。
- 切换时更新 `<html lang>`、`document.title` 以及 description / keywords / og / twitter 等元信息，并派发 `langchange` 事件，由 `app.js` 重绘动态渲染的区域（账号列表、倒计时提示、弹窗文案）。
- 新增语言只需在 `LANGS` 与 `DICT` 里补一套键值，并在语言切换区加一个 `data-lang="xx"` 按钮。
- 若希望首次访问一律显示中文，把 `i18n.js` 里的 `AUTO_DETECT` 改为 `false`。

> 注：英文内容在客户端渲染，源码 HTML 仍是中文；若要让搜索引擎分别收录两种语言，建议再生成一份静态 `/en/` 页面并把 `hreflang` 指向它。

## 技术实现

- **TOTP（RFC 6238）**：8 字节大端时间计数器 → `crypto.subtle.importKey('raw', key, {name:'HMAC', hash})` → `sign` → 动态截断（RFC 4226）→ 取模补零。
- **Base32 解码**：手写实现，无第三方依赖，兼容小写与空格分隔。
- **二维码**：`jsQR` 解码 `canvas` 像素；上传与全局粘贴共用同一解码路径。
- **无构建、无框架**：原生 HTML + CSS + ES5 风格 JS，`defer` 引入，双击 `index.html` 即可运行。
- **样式**：桌面端采用固定侧栏和双栏工作区，手机端切换为顶部导航与单栏布局。

## 目录结构

```text
mfa.ewbang.com/
├── index.html              # 页面结构 + SEO / Open Graph / JSON-LD
├── favicon.svg             # 盾牌对勾图标
├── robots.txt
├── sitemap.xml
├── README.md
└── static/
    ├── css/style.css       # 全部样式（设计令牌、布局、响应式、动效）
    ├── js/vendor/qrcode-2.0.4.js  # qrcode-generator（MIT），本地生成二维码
    ├── js/app.js           # TOTP、二维码、存储、导入导出、交互
    ├── js/i18n.js          # 中英文文案字典与切换逻辑
    └── img/og-mfa.png      # 1200×630 分享图
```

## 本地运行

不需要 Node、不需要构建，任选一种：

```bash
# 方式一：直接打开
open index.html          # macOS
start index.html         # Windows

# 方式二：起一个静态服务（推荐，剪贴板与字体行为更接近线上）
python -m http.server 8080
# 然后访问 http://localhost:8080
```

## 部署

纯静态站点，把整个目录丢到任意静态托管即可（Nginx、对象存储、Cloudflare Pages、Vercel、GitHub Pages 等）。若要启用 `crypto.subtle`，请确保通过 **HTTPS 或 localhost** 访问——非安全上下文下浏览器会禁用 WebCrypto。

## 浏览器支持

Chrome / Edge / Firefox / Safari 的最近两个大版本。依赖 `crypto.subtle`（需安全上下文）、`localStorage`、`IntersectionObserver`；jsQR 加载失败只影响二维码识别，手动粘贴密钥仍可正常使用。

## 常见问题

**验证码和手机 App 不一致？**
先确认系统时间准确，开启系统自动对时，再检查链接里的 `period` / `digits` / `algorithm` 是否被正确识别。

**密钥会被上传吗？**
不会。页面没有后端，验证码在浏览器内存中计算；不使用二维码识别时没有第三方请求，首次识别二维码时才按需加载 jsQR。

**换电脑怎么迁移？**
旧设备导出 JSON，新设备用「导入备份」选合并即可。

**能当密码管理器用吗？**
不能。它只保存 TOTP 密钥，且以明文存在 `localStorage`，定位是临时/轻量取码工具，不适合存放高价值长期凭据。

## 反馈

发现 bug、想加功能，或对隐私说明有疑问，都可以到 [GitHub Issues](https://github.com/ewbang/mfa.ewbang.com/issues) 提，站点页脚也放了同名入口。反馈时建议附上浏览器与系统版本；**请勿贴出真实密钥或验证码**，需要复现请用 `JBSWY3DPEHPK3PXP` 这类测试密钥。

## 许可

页面代码可自由参考与修改；「ewbang」名称与品牌视觉除外。
