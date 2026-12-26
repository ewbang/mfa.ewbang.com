/* ============================================================
   ewbang · MFA —— 中英文切换（i18n）
   用法：
   1) HTML 上加 data-i18n="key"        → 替换 textContent
   2) HTML 上加 data-i18n-html="key"   → 替换 innerHTML（含 <kbd>/<br> 等）
   3) HTML 上加 data-i18n-attr="attr:key;attr2:key2" → 替换属性
   4) 脚本里用 window.I18N.t('key', {n: 3}) 取文案
   切语言后会派发 document 上的 langchange 事件，动态渲染的部分自行重绘。
   ============================================================ */
(function () {
    'use strict';

    var LANG_KEY = 'mfaLang';
    var LANGS = ['zh', 'en'];
    // 首次访问是否跟随浏览器语言。设为 false 则一律先显示中文，由用户手动切换。
    var AUTO_DETECT = true;
    // 首次访问且无法从浏览器语言判断时的兜底语言
    var FALLBACK_LANG = 'zh';

    var DICT = {
        zh: {
            'ui.title': '身份验证器',
            'ui.tool': '验证码工具',
            'ui.intro': '使用介绍',
            'ui.subtitle': '在线生成 TOTP 动态验证码',
            'ui.local': '本地计算 · 不上传密钥',
            'clock.source': '验证码计算时间 · 本机时钟',
            'clock.details': '时间说明',
            'clock.unix': 'Unix 时间戳（秒）',
            'clock.help': '以上时间都来自本机，网页未联网校时。时区只影响时间的显示。若设备时钟偏快或偏慢，验证码可能失效，请在系统设置中开启自动同步时间。',
            'ui.add': '添加验证密钥',
            'ui.text': '密钥或链接',
            'ui.qr': '二维码',
            'ui.label': 'Base32 密钥 / otpauth 链接',
            'ui.paste': '粘贴密钥或链接',
            'ui.pasteError': '请在输入框使用 Ctrl+V 粘贴',
            'ui.upload': '上传二维码图片',
            'ui.hint': '或 Ctrl+V 粘贴截图',
            'ui.current': '当前验证码',
            'ui.example': '界面示例',
            'ui.accounts': '本地账号',
            'ui.import': '导入备份',
            'ui.export': '导出备份',
            'ui.backup': '账号仅保存在当前浏览器，请妥善备份。',
            'ui.clear': '清空本地记录',
            'ui.guide': '使用说明',
            'ui.support': '支持 SHA-1 / SHA-256 / SHA-512 · 6 / 8 位验证码',
            'qr.show': '显示二维码，用其他验证器扫码添加',
            'qr.title': '扫码添加账号',
            'qr.help': '确认名称后，用其他验证器扫码。修改仅对本次二维码生效。',
            'qr.issuer': '平台名称',
            'qr.account': '账号名称',
            'qr.warning': '二维码包含账号密钥，任何扫码的人都能生成验证码。请勿分享或截图。',
            'qr.error': '无法生成二维码，请检查账号信息或在其他验证器中手动添加。',
            /* ---------- 文档元信息 ---------- */
            'meta.title': '多因素身份验证 MFA - 在线 TOTP 验证码生成器',
            'meta.desc': '免费在线 MFA / TOTP 验证码生成器：粘贴 Base32 密钥、otpauth 链接或上传二维码，即刻生成 6 位动态验证码，浏览器本地计算、密钥不上传。',
            'meta.keywords': '多因素身份验证,MFA,TOTP,验证码生成器,二次验证码,2FA验证码,otpauth,chatGPT身份验证器,动态口令,谷歌验证器',
            'meta.ogAlt': '多因素身份验证 MFA 在线 TOTP 验证码生成器',
            'meta.siteName': '多因素身份验证 MFA 在线工具',

            /* ---------- 顶栏 ---------- */
            'brand.name': '多因素身份验证',
            'brand.tail': '在线工具',
            'brand.aria': '多因素身份验证 MFA 在线工具',
            'nav.aria': '页面导航',
            'nav.intro': '介绍',
            'nav.faq': '常见问题',
            'nav.source': '源码',
            'nav.sourceAria': '源码（GitHub，新窗口打开）',
            'lang.group': '语言切换',
            'lang.zh': '中文',
            'lang.en': '英文',

            /* ---------- 首屏 ---------- */
            'noscript': '本工具需要 JavaScript 才能计算 TOTP 验证码，请在浏览器中开启后刷新页面。TOTP 是基于时间的一次性密码（RFC 6238），由共享密钥与当前时间共同计算得出，每 30 秒更新一次。',
            'hero.eyebrow': 'RFC 6238 · 浏览器本地计算',
            'hero.title': '多因素身份验证',
            'hero.lede': '粘贴 Base32 密钥或 otpauth 链接，或上传二维码，即刻生成动态验证码。兼容 Google Authenticator、Microsoft Authenticator、1Password 等主流认证应用。',
            'hero.pointsAria': '工具特点',
            'hero.point1': '验证码计算不联网',
            'hero.point2': '密钥只保存在本机',
            'hero.point3': 'SHA-1 / 256 / 512，6 或 8 位',

            /* ---------- 01 密钥 ---------- */
            'step1.title': '密钥或二维码',
            'step1.hint': '支持 Base32 / otpauth',
            'input.label': '密钥、otpauth 链接或二维码',
            'input.placeholder': '粘贴密钥或 otpauth:// 链接',
            'input.clearAria': '清空输入',
            'upload.btn': '上传二维码图片',
            'tool.hint': '或按 <kbd>Ctrl</kbd><kbd>V</kbd> 直接粘贴二维码截图',
            'switch.title': '关闭后停止自动保存，仍可手动保存当前账号',
            'save.manual': '保存到本地',
            'save.done': '已保存到本地账号',
            'save.exists': '该账号已保存在本地',
            'switch.label': '记住这台设备',

            /* ---------- 02 验证码 ---------- */
            'step2.title': '动态验证码',
            'code.meta': '每 {n} 秒自动更新',
            'code.caption': '当前验证码',
            'copy.label': '复制验证码',
            'copy.copied': '已复制',
            'code.note.empty': '输入密钥后自动生成',
            'code.note.live': '仅在本机计算，用完即弃',
            'parsed.label': '参数',
            'unit.digits': '{n} 位',
            'unit.seconds': '{n} 秒',

            /* ---------- 03 账号列表 ---------- */
            'step3.title': '已记住的账号',
            'export.btn': '导出',
            'export.menuTitle': '导入 / 导出密钥',
            'export.menuTitleEmpty': '暂无密钥，可导入 JSON 备份',
            'export.json.title': 'JSON 备份',
            'export.json.desc': '含全部参数，便于长期归档',
            'export.csv.title': 'CSV 表格',
            'export.csv.desc': 'Excel / Numbers 可直接打开',
            'export.otpauth.title': 'otpauth 链接',
            'export.otpauth.desc': '复制为文本，可粘贴到认证器',
            'export.warn': '导出内容为明文密钥，请勿存放在共享设备或公开仓库。',
            'export.import.title': '导入 JSON 备份',
            'export.import.desc': '按 issuer·label·secret 去重合并',
            'csv.headers': '名称,来源,账号标识,密钥,算法,位数,周期(秒),otpauth 链接',
            'list.clear': '清空全部本地记录',
            'list.empty.title': '还没有记住的账号',
            'list.empty.desc': '点击「保存到本地」单独保存，或勾选「记住这台设备」自动保存。',
            'list.empty.import': '从 JSON 备份导入',
            'rename.title': '修改平台与账号名称',
            'rename.error': '名称未保存，请检查浏览器存储权限和剩余空间。',
            'list.issuerFallback': '本地账号',
            'act.save': '保存名称',
            'act.rename': '重命名',
            'act.copy': '复制验证码',
            'act.delete': '删除该账号',
            'account.unnamed': '未命名账号',
            'account.manual': '手动输入的密钥',
            'side.note': '所有密钥仅保存在本机浏览器中，不会上传至任何服务器。',

            /* ---------- 正文 ---------- */
            'doc.title': '使用介绍',
            'doc.lede': '从网站获取密钥或绑定二维码，即可在本机生成动态验证码。',
            'doc.start': '打开验证码工具',
            'doc1.title': '三步获取验证码',
            'doc1.step1': '添加密钥',
            'doc1.li1': '粘贴 Base32 密钥或 otpauth 链接，也可以上传二维码图片，或按 Ctrl+V 粘贴截图。',
            'doc1.step2': '查看动态验证码',
            'doc1.li2': '输入有效密钥后，示例会变成实时验证码。圆环显示剩余秒数，最后 5 秒会变成橙色。',
            'doc1.step3': '复制并验证',
            'doc1.li3': '点击「复制验证码」，回到登录页面粘贴。如果倒计时快结束了，等新验证码出现后再复制。',
            'doc2.title': '验证码参数',
            'doc2.p': '直接输入密钥时使用下列默认值。导入 otpauth 链接时，工具会读取链接中的参数。',
            'doc.algorithm': '算法',
            'doc.digits': '位数',
            'doc.period': '刷新周期',
            'doc.default': '默认值',
            'doc.supported': '支持范围',
            'doc.setting': '参数',
            'doc3.title': '账号保存与迁移',
            'doc.save': '本机保存',
            'doc3.p': '勾选「记住这台设备」可自动保存账号。关闭后，仍可点「保存到本地」单独保存当前账号。请勿在公共设备上保存密钥。',
            'doc.move': '扫码添加',
            'doc.moveText': '点击复制按钮旁的二维码图标，确认平台和账号名称，再用另一台设备上的验证器扫码。',
            'doc.backup': '备份与恢复',
            'doc.backupText': '换设备或清除浏览器数据前，先导出 JSON 备份。文件包含密钥，请妥善保管。',
            'doc.about': '动态验证码是如何生成的？',
            'doc.aboutText': '多因素身份验证（MFA）在密码之外增加了一道验证。使用 TOTP 时，网站和验证器用同一密钥和当前时间段分别计算验证码。本工具使用浏览器的 Web Crypto 接口完成计算，时间取自本机时钟。',
            'faq.search': '搜索问题或答案',
            'faq.codes': '验证码与时间',
            'faq.setup': '添加与迁移',
            'faq.security': '安全与隐私',
            'faq.empty': '没有找到相关问题，请换个关键词试试。',
            'faq.reset': '查看全部问题',
            'faq.guide': '查看使用介绍',

            'faq.title': '常见问题',
            'faq.q1': '验证码一直提示错误怎么办？',
            'faq.a1': '请先核对页面顶部的本机时间。验证码按时间段生成，默认周期为 30 秒。设备时间与服务器时间偏差过大时，请开启系统自动对时，等待新验证码再试。如果仍然失败，确认密钥是否属于该站点、该站点是否要求 8 位验证码或 SHA-256 算法，可从 otpauth 链接的 digits、algorithm 参数确认。',
            'faq.q2': '这个工具会把密钥上传到服务器吗？',
            'faq.a2': '不会。页面是纯静态前端，验证码由浏览器内置的 Web Crypto 接口在本地计算，没有后端接口。除二维码图片识别需要加载解码库外，其余功能在页面加载后断网仍可使用。',
            'faq.q3': '支持哪些输入方式？',
            'faq.a3': 'Base32 密钥、otpauth://totp 链接、二维码图片（上传或 Ctrl+V 粘贴截图）。开启「记住这台设备」后，解析过的账号会保存在本机列表里，可重命名、复制验证码、导出 JSON 备份或再次导入。',
            'faq.q4': '8 位验证码、SHA-256 的站点能用吗？',
            'faq.a4': '可以。用 otpauth 链接导入时会读取链接中的 digits、algorithm、period 参数并按参数计算；直接粘贴纯 Base32 密钥时，按 SHA-1、6 位、30 秒的通用配置计算。',
            'faq.q5': '换设备或清理了浏览器数据怎么办？',
            'faq.a5': '先把账号列表导出为 JSON，在新设备上通过「导入 JSON 备份」还原，导入会按 issuer + label + secret 去重合并；没有备份只能重新扫码或重新获取密钥。',
            'faq.q6': '比短信验证码更安全吗？',
            'faq.a6': 'TOTP 完全离线生成，不依赖运营商网络，不存在短信被截获或 SIM 卡被补办的风险，短信验证码目前仍是社工攻击与 SIM swap 的主要目标之一。不过任何二次验证都无法防御钓鱼网站，输入验证码前请确认域名。',

            /* ---------- 页脚 ---------- */
            'foot.copyTail': 'ewbang · 多因素身份验证工具',
            'foot.navAria': '页脚导航',
            'foot.intro': '工具介绍',
            'foot.faq': '常见问题',
            'foot.more': '更多工具',
            'foot.feedback': '意见反馈',
            'foot.feedbackAria': '意见反馈（GitHub Issues，新窗口打开）',
            'toTop.aria': '返回页面顶部',

            /* ---------- 导入弹窗 ---------- */
            'import.title': '导入密钥备份',
            'modal.closeAria': '关闭',
            'import.statFile': '文件内',
            'import.statNew': '可新增',
            'import.statDup': '已存在',
            'import.merge.title': '合并到现有列表',
            'import.merge.desc': '保留本地记录，只补充文件中的新密钥',
            'import.replace.title': '覆盖本地列表',
            'import.replace.desc': '先清空现有记录再导入，此操作不可撤销',
            'import.cancel': '取消',
            'import.confirm': '导入',
            'import.note': '另有 {n} 条记录因密钥非法或字段缺失被忽略。',
            'import.footerReplace': '覆盖为 {n} 条',
            'import.footerReplaceEmpty': '没有可导入的条目',
            'import.footerImport': '导入 {n} 条',
            'import.footerNone': '没有新条目',

            /* ---------- 删除弹窗 ---------- */
            'delete.title': '删除这个账号？',
            'delete.body': '删除后本机将不再保留该密钥，且无法撤销。若这是唯一副本，建议先导出备份。',
            'delete.backup': '先导出 JSON 备份',
            'delete.cancel': '取消',
            'delete.confirm': '删除',

            /* ---------- 清空弹窗 ---------- */
            'clear.title': '清空全部本地记录？',
            'clear.desc': '本机保存的 {n} 条密钥将被移除',
            'clear.body': '删除后无法撤销。清空后需要重新扫描二维码或手动输入密钥，才能再次生成验证码。',
            'clear.cancel': '取消',
            'clear.confirm': '清空 {n} 条',

            /* ---------- 行内倒计时 ---------- */
            'timer.every': '每 {n} 秒自动更新',
            'timer.left': '{n} 秒后刷新',

            /* ---------- 提示（toast） ---------- */
            'toast.loadQr': '正在加载二维码识别组件…',
            'toast.qrOk': '二维码解析成功',
            'toast.copied': '验证码已复制',
            'toast.copyFail': '复制失败，请手动复制',
            'toast.codePending': '验证码尚未生成，请稍候',
            'toast.renamed': '平台和账号名称已保存',
            'toast.nameEmpty': '请输入账号名称',
            'toast.deleted': '已删除「{name}」',
            'toast.cleared': '已清空全部本地账号',
            'toast.exportedJson': '已导出 {n} 条密钥（JSON）',
            'toast.exportedCsv': '已导出 {n} 条密钥（CSV）',
            'toast.copiedOtpauth': '已复制 {n} 条 otpauth 链接',
            'toast.noExport': '还没有可导出的密钥',
            'toast.replaced': '已覆盖为 {n} 条密钥',
            'toast.imported': '已导入 {n} 条密钥',
            'toast.importedDup': '已导入 {n} 条密钥，跳过 {d} 条重复',
            'toast.noNew': '没有需要导入的新条目',
            'toast.storageRead': '本地密钥读取失败，原始数据已备份为 {key}',
            'toast.storageWrite': '本地保存失败：{msg}',
            'toast.rememberFail': '保存「记住这台设备」设置失败',
            'toast.fileTooBig': '文件超过 2MB，请确认选择的是 JSON 备份',
            'toast.badJson': '不是有效的 JSON 文件',
            'toast.noAccounts': '文件里没有找到 accounts 数组',
            'toast.noSecrets': '文件里没有可识别的密钥记录',
            'toast.readFail': '读取文件失败，请重试',

            /* ---------- 校验与错误 ---------- */
            'err.secretEmpty': '密钥不能为空',
            'err.secretChars': '密钥包含非法字符（仅支持 A-Z 和 2-7）',
            'err.secretShort': '密钥太短',
            'err.otpauthFormat': 'otpauth 链接格式不正确',
            'err.otpauthType': '仅支持 TOTP 类型的链接',
            'err.otpauthSecret': '链接中缺少 secret 密钥',
            'err.otpauthSecretBad': '链接中的 secret 不是合法的 Base32 密钥',
            'err.inputEmpty': '请输入密钥或 otpauth 链接',
            'err.noCrypto': '当前环境不支持 Web Crypto，请通过 HTTPS 或 localhost 访问',
            'err.qrDecode': '二维码识别失败，请换一张图片',
            'err.qrNotFound': '未能识别图片中的二维码，请换一张清晰截图',
            'err.imageRead': '图片读取失败，请换一张图片',
            'err.qrLib': '二维码解码库加载失败，请检查网络后重试',
            'err.export': '导出失败：{msg}'
        },

        en: {
            'ui.title': 'Authenticator',
            'ui.tool': 'Code generator',
            'ui.intro': 'Introduction',
            'ui.subtitle': 'Generate time-based one-time passwords',
            'ui.local': 'Local only · No secret uploads',
            'clock.source': 'Code time · Device clock',
            'clock.details': 'Time details',
            'clock.unix': 'Unix time (seconds)',
            'clock.help': 'All times come from this device. The page does not sync with a time server. Your time zone only affects the display. If the device clock runs fast or slow, codes may fail. Enable automatic time sync in your system settings.',
            'ui.add': 'Add a secret',
            'ui.text': 'Secret or link',
            'ui.qr': 'QR code',
            'ui.label': 'Base32 secret / otpauth link',
            'ui.paste': 'Paste secret or link',
            'ui.pasteError': 'Press Ctrl+V in the input field to paste',
            'ui.upload': 'Upload a QR code',
            'ui.hint': 'or paste a screenshot with Ctrl+V',
            'ui.current': 'Current code',
            'ui.example': 'Example',
            'ui.accounts': 'Local accounts',
            'ui.import': 'Import backup',
            'ui.export': 'Export backup',
            'ui.backup': 'Accounts are stored in this browser only. Keep a backup.',
            'ui.clear': 'Clear local data',
            'ui.guide': 'User guide',
            'ui.support': 'SHA-1 / SHA-256 / SHA-512 · 6 or 8 digits',
            'qr.show': 'Show QR code to add to another authenticator',
            'qr.title': 'Scan to add account',
            'qr.help': 'Check the names, then scan with your other authenticator. Edits only affect this QR code.',
            'qr.issuer': 'Platform',
            'qr.account': 'Account name',
            'qr.warning': 'This QR code contains your secret. Anyone who scans it can generate your codes. Do not share it or take screenshots.',
            'qr.error': 'Could not generate a QR code. Check the account details or add it manually.',
            /* ---------- meta ---------- */
            'meta.title': 'Multi-Factor Authentication (MFA) — Online TOTP Code Generator',
            'meta.desc': 'Free online MFA / TOTP code generator. Paste a Base32 secret, an otpauth link or upload a QR code to get a 6-digit code instantly. Everything is computed in your browser and secrets are never uploaded.',
            'meta.keywords': 'MFA,TOTP,authenticator,2FA code generator,one-time password,otpauth,Google Authenticator,Microsoft Authenticator,two-factor authentication',
            'meta.ogAlt': 'Online multi-factor authentication (MFA) TOTP code generator',
            'meta.siteName': 'Multi-factor authentication (MFA) online tool',

            /* ---------- topbar ---------- */
            'brand.name': 'Multi-factor authentication',
            'brand.tail': 'online tool',
            'brand.aria': 'Multi-factor authentication MFA online tool',
            'nav.aria': 'Page navigation',
            'nav.intro': 'Overview',
            'nav.faq': 'FAQ',
            'nav.source': 'Source',
            'nav.sourceAria': 'Source code (GitHub, opens in a new tab)',
            'lang.group': 'Language',
            'lang.zh': 'Chinese',
            'lang.en': 'English',

            /* ---------- hero ---------- */
            'noscript': 'This tool needs JavaScript to compute TOTP codes. Enable it and reload the page. TOTP is a time-based one-time password (RFC 6238), derived from a shared secret and the current time and refreshed every 30 seconds.',
            'hero.eyebrow': 'RFC 6238 · computed in your browser',
            'hero.title': 'Multi-factor authentication',
            'hero.lede': 'Paste a Base32 secret or an otpauth link, or upload a QR code, and get a code instantly. Works with Google Authenticator, Microsoft Authenticator, 1Password and other popular authenticator apps.',
            'hero.pointsAria': 'Key features',
            'hero.point1': 'Codes are computed with no network request',
            'hero.point2': 'Secrets never leave this device',
            'hero.point3': 'SHA-1 / 256 / 512, 6 or 8 digits',

            /* ---------- 01 secret ---------- */
            'step1.title': 'Secret or QR code',
            'step1.hint': 'Base32 / otpauth supported',
            'input.label': 'Secret, otpauth link or QR code',
            'input.placeholder': 'Paste a Base32 secret or an otpauth://totp/... link',
            'input.clearAria': 'Clear input',
            'upload.btn': 'Upload QR image',
            'tool.hint': 'or press <kbd>Ctrl</kbd><kbd>V</kbd> to paste a screenshot',
            'switch.title': 'Turn off automatic saving and save individual accounts manually',
            'save.manual': 'Save locally',
            'save.done': 'Account saved locally',
            'save.exists': 'Account already saved locally',
            'switch.label': 'Remember this device',

            /* ---------- 02 code ---------- */
            'step2.title': 'One-time code',
            'code.meta': 'Refreshes every {n}s',
            'code.caption': 'Current code',
            'copy.label': 'Copy code',
            'copy.copied': 'Copied',
            'code.note.empty': 'Enter a secret to generate a code',
            'code.note.live': 'Computed locally, single use',
            'parsed.label': 'Parameters',
            'unit.digits': '{n} digits',
            'unit.seconds': '{n}s',

            /* ---------- 03 accounts ---------- */
            'step3.title': 'Saved accounts',
            'export.btn': 'Export',
            'export.menuTitle': 'Import / export secrets',
            'export.menuTitleEmpty': 'No secrets yet — you can import a JSON backup',
            'export.json.title': 'JSON backup',
            'export.json.desc': 'Every parameter, best for long-term archiving',
            'export.csv.title': 'CSV spreadsheet',
            'export.csv.desc': 'Opens directly in Excel / Numbers',
            'export.otpauth.title': 'otpauth links',
            'export.otpauth.desc': 'Copy as text and paste into any authenticator',
            'export.warn': 'Exports contain plaintext secrets. Keep them off shared devices and public repositories.',
            'export.import.title': 'Import JSON backup',
            'export.import.desc': 'Merged and de-duplicated by issuer·label·secret',
            'csv.headers': 'Name,Issuer,Label,Secret,Algorithm,Digits,Period(s),otpauth link',
            'list.clear': 'Clear all local records',
            'list.empty.title': 'No saved accounts yet',
            'list.empty.desc': 'Use “Save locally” for one account or “Remember this device” for automatic saving.',
            'list.empty.import': 'Import from JSON backup',
            'rename.title': 'Edit platform and account names',
            'rename.error': 'Names could not be saved. Check browser storage permissions and available space.',
            'list.issuerFallback': 'Local account',
            'act.save': 'Save name',
            'act.rename': 'Rename',
            'act.copy': 'Copy code',
            'act.delete': 'Delete account',
            'account.unnamed': 'Unnamed account',
            'account.manual': 'Manually entered secret',
            'side.note': 'All secrets stay in this browser. Nothing is ever uploaded to a server.',

            /* ---------- article ---------- */
            'doc.title': 'User guide',
            'doc.lede': 'Use a setup key or QR code from a website to generate verification codes on this device.',
            'doc.start': 'Open generator',
            'doc1.title': 'Get a code in three steps',
            'doc1.step1': 'Add a secret',
            'doc1.li1': 'Paste a Base32 secret or an otpauth link. You can also upload a QR code or paste a screenshot with Ctrl+V.',
            'doc1.step2': 'Check the current code',
            'doc1.li2': 'A live code replaces the example once the secret is valid. The timer turns orange in the last five seconds.',
            'doc1.step3': 'Copy and verify',
            'doc1.li3': 'Select “Copy code” and paste it on the sign-in page. If time is running out, wait for the next code.',
            'doc2.title': 'Code settings',
            'doc2.p': 'A plain secret uses the defaults below. An otpauth link supplies its own settings.',
            'doc.algorithm': 'Algorithm',
            'doc.digits': 'Digits',
            'doc.period': 'Period',
            'doc.default': 'Default',
            'doc.supported': 'Supported',
            'doc.setting': 'Setting',
            'doc3.title': 'Saving and moving accounts',
            'doc.save': 'Save locally',
            'doc3.p': '“Remember this device” saves accounts automatically. With it off, use “Save locally” for just this account. Avoid saving secrets on shared devices.',
            'doc.move': 'Scan to add',
            'doc.moveText': 'Select the QR icon next to Copy, check the platform and account name, then scan with another authenticator.',
            'doc.backup': 'Back up and restore',
            'doc.backupText': 'Export a JSON backup before switching devices or clearing browser data. Keep the file private because it contains your secrets.',
            'doc.about': 'How are codes generated?',
            'doc.aboutText': 'Multi-factor authentication (MFA) adds a check beyond your password. With TOTP, the site and authenticator each calculate a code using the same secret and time interval. This tool uses the browser’s Web Crypto API and the device clock.',
            'faq.search': 'Search questions and answers',
            'faq.codes': 'Codes and timing',
            'faq.setup': 'Setup and migration',
            'faq.security': 'Security and privacy',
            'faq.empty': 'No matches. Try a different keyword.',
            'faq.reset': 'Show all questions',
            'faq.guide': 'Read the guide',

            'faq.title': 'Frequently asked questions',
            'faq.q1': 'Why does my code keep getting rejected?',
            'faq.a1': 'Check the device time shown above the generator. Codes change every 30 seconds by default. If your clock is off, enable automatic time sync and try a fresh code. If it still fails, check that the secret belongs to that site and whether the site expects 8 digits or SHA-256 — the digits and algorithm parameters in the otpauth link tell you.',
            'faq.q2': 'Are my secrets uploaded to a server?',
            'faq.a2': 'No. This is a purely static front end and codes are computed locally through the browser Web Crypto API; there is no backend endpoint. Apart from fetching the QR decoder, everything keeps working offline once the page has loaded.',
            'faq.q3': 'Which input formats are supported?',
            'faq.a3': 'Base32 secrets, otpauth://totp links and QR images (upload, or paste a screenshot with Ctrl+V). With Remember this device on, parsed accounts stay in a local list where you can rename them, copy codes, export a JSON backup or import it again.',
            'faq.q4': 'Does it work with 8-digit or SHA-256 sites?',
            'faq.a4': 'Yes. Importing an otpauth link reads its digits, algorithm and period parameters and computes accordingly. A bare Base32 secret uses the default SHA-1, 6-digit, 30-second setup.',
            'faq.q5': 'What if I switch devices or clear browser data?',
            'faq.a5': 'Export the list as JSON first, then restore it on the new device with Import JSON backup; imports are de-duplicated by issuer + label + secret. Without a backup you have to scan the QR code or fetch the secret again.',
            'faq.q6': 'Is it safer than SMS codes?',
            'faq.a6': 'TOTP is generated fully offline, so there is no carrier network to intercept and no SIM-swap risk — SMS codes remain a prime target for social engineering and SIM swapping. No second factor stops phishing though, so always check the domain before you type a code.',

            /* ---------- footer ---------- */
            'foot.copyTail': 'ewbang · MFA tools',
            'foot.navAria': 'Footer navigation',
            'foot.intro': 'About',
            'foot.faq': 'FAQ',
            'foot.more': 'More tools',
            'foot.feedback': 'Feedback',
            'foot.feedbackAria': 'Send feedback (GitHub Issues, opens in a new tab)',
            'toTop.aria': 'Back to top',

            /* ---------- import modal ---------- */
            'import.title': 'Import secret backup',
            'modal.closeAria': 'Close',
            'import.statFile': 'In file',
            'import.statNew': 'New',
            'import.statDup': 'Existing',
            'import.merge.title': 'Merge into current list',
            'import.merge.desc': 'Keep local records and add only the new secrets from the file',
            'import.replace.title': 'Replace local list',
            'import.replace.desc': 'Clear existing records first — this cannot be undone',
            'import.cancel': 'Cancel',
            'import.confirm': 'Import',
            'import.note': '{n} entries were skipped because the secret was invalid or fields were missing.',
            'import.footerReplace': 'Replace with {n}',
            'import.footerReplaceEmpty': 'Nothing to import',
            'import.footerImport': 'Import {n}',
            'import.footerNone': 'No new entries',

            /* ---------- delete modal ---------- */
            'delete.title': 'Delete this account?',
            'delete.body': 'The secret will be removed from this device and the change cannot be undone. If this is your only copy, export a backup first.',
            'delete.backup': 'Export a JSON backup first',
            'delete.cancel': 'Cancel',
            'delete.confirm': 'Delete',

            /* ---------- clear modal ---------- */
            'clear.title': 'Clear all local records?',
            'clear.desc': '{n} secrets stored on this device will be removed',
            'clear.body': 'This cannot be undone. You will need to scan the QR code or enter the secret again to generate codes.',
            'clear.cancel': 'Cancel',
            'clear.confirm': 'Clear {n}',

            /* ---------- row timer ---------- */
            'timer.every': 'Refreshes every {n}s',
            'timer.left': 'Refreshes in {n}s',

            /* ---------- toasts ---------- */
            'toast.loadQr': 'Loading the QR decoder…',
            'toast.qrOk': 'QR code decoded',
            'toast.copied': 'Code copied',
            'toast.copyFail': 'Copy failed, please copy manually',
            'toast.codePending': 'Code not ready yet, one moment',
            'toast.renamed': 'Platform and account names saved',
            'toast.nameEmpty': 'Enter an account name',
            'toast.deleted': 'Deleted "{name}"',
            'toast.cleared': 'All local accounts cleared',
            'toast.exportedJson': 'Exported {n} accounts (JSON)',
            'toast.exportedCsv': 'Exported {n} accounts (CSV)',
            'toast.copiedOtpauth': 'Copied {n} otpauth links',
            'toast.noExport': 'There is nothing to export yet',
            'toast.replaced': 'Replaced with {n} accounts',
            'toast.imported': 'Imported {n} accounts',
            'toast.importedDup': 'Imported {n} accounts, skipped {d} duplicates',
            'toast.noNew': 'No new accounts to import',
            'toast.storageRead': 'Could not read local secrets; the raw data was backed up as {key}',
            'toast.storageWrite': 'Could not save locally: {msg}',
            'toast.rememberFail': 'Could not save the Remember this device setting',
            'toast.fileTooBig': 'File is larger than 2MB — is it really a JSON backup?',
            'toast.badJson': 'That is not a valid JSON file',
            'toast.noAccounts': 'No accounts array found in the file',
            'toast.noSecrets': 'No usable secrets found in the file',
            'toast.readFail': 'Could not read the file, please try again',

            /* ---------- validation ---------- */
            'err.secretEmpty': 'The secret cannot be empty',
            'err.secretChars': 'The secret contains invalid characters (A-Z and 2-7 only)',
            'err.secretShort': 'The secret is too short',
            'err.otpauthFormat': 'This otpauth link is malformed',
            'err.otpauthType': 'Only TOTP links are supported',
            'err.otpauthSecret': 'The link has no secret parameter',
            'err.otpauthSecretBad': 'The secret in this link is not valid Base32',
            'err.inputEmpty': 'Enter a secret or an otpauth link',
            'err.noCrypto': 'Web Crypto is unavailable here — open the page over HTTPS or localhost',
            'err.qrDecode': 'Could not decode the QR code, try another image',
            'err.qrNotFound': 'No QR code found in that image, try a sharper screenshot',
            'err.imageRead': 'Could not read that image, try another file',
            'err.qrLib': 'Failed to load the QR decoder, check your connection and retry',
            'err.export': 'Export failed: {msg}'
        }
    };

    var current = FALLBACK_LANG;

    /* ---------- 当前语言判定 ---------- */
    function normalize(lang) {
        var value = String(lang || '').toLowerCase();
        if (value.indexOf('zh') === 0) return 'zh';
        if (value.indexOf('en') === 0) return 'en';
        return '';
    }

    function fromQuery() {
        try {
            var match = window.location.search.match(/[?&]lang=([^&]+)/i);
            return match ? normalize(decodeURIComponent(match[1])) : '';
        } catch (e) {
            return '';
        }
    }

    function fromStorage() {
        try {
            return normalize(localStorage.getItem(LANG_KEY));
        } catch (e) {
            return '';
        }
    }

    function detect() {
        // 优先级：URL 参数（便于分享指定语言）> 上次选择 > 浏览器语言 > 兜底
        return fromQuery() ||
            fromStorage() ||
            (AUTO_DETECT ? normalize(navigator.language) : '') ||
            FALLBACK_LANG;
    }

    /* ---------- 取词 ---------- */
    function t(key, vars) {
        var table = DICT[current] || DICT[FALLBACK_LANG];
        var text = table[key];
        if (text === undefined) text = DICT[FALLBACK_LANG][key];
        if (text === undefined) return key;
        if (vars) {
            text = String(text).replace(/\{(\w+)\}/g, function (all, name) {
                return vars[name] === undefined ? all : String(vars[name]);
            });
        }
        return text;
    }

    /* ---------- 应用 ---------- */
    function each(selector, fn) {
        Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
    }

    function setMeta(attr, name, value) {
        if (!value) return;
        var node = document.querySelector('meta[' + attr + '="' + name + '"]');
        if (node) node.setAttribute('content', value);
    }

    function applyAttributes(node) {
        var spec = node.getAttribute('data-i18n-attr') || '';
        spec.split(';').forEach(function (pair) {
            var parts = pair.split(':');
            if (parts.length !== 2) return;
            var attr = parts[0].trim();
            var key = parts[1].trim();
            if (!attr || !key) return;
            // 只替换确实存在的键，避免把缺少翻译的属性清空
            var table = DICT[current];
            if (table[key] === undefined) return;
            node.setAttribute(attr, t(key));
        });
    }

    function apply(lang) {
        current = LANGS.indexOf(lang) > -1 ? lang : FALLBACK_LANG;

        document.documentElement.setAttribute('lang', current === 'en' ? 'en' : 'zh-CN');

        each('[data-i18n]', function (node) {
            var key = node.getAttribute('data-i18n');
            if (DICT[current][key] === undefined) return;
            node.textContent = t(key);
        });

        each('[data-i18n-html]', function (node) {
            var key = node.getAttribute('data-i18n-html');
            if (DICT[current][key] === undefined) return;
            node.innerHTML = t(key);
        });

        each('[data-i18n-attr]', applyAttributes);

        // 搜索与分享用的元信息
        document.title = t('meta.title');
        setMeta('name', 'description', t('meta.desc'));
        setMeta('name', 'keywords', t('meta.keywords'));
        setMeta('property', 'og:title', t('meta.title'));
        setMeta('property', 'og:description', t('meta.desc'));
        setMeta('property', 'og:locale', current === 'en' ? 'en_US' : 'zh_CN');
        setMeta('property', 'og:site_name', t('meta.siteName'));
        setMeta('property', 'og:image:alt', t('meta.ogAlt'));
        setMeta('name', 'twitter:title', t('meta.title'));
        setMeta('name', 'twitter:description', t('meta.desc'));

        // 切换器自身状态
        each('[data-lang]', function (btn) {
            var on = btn.getAttribute('data-lang') === current;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        });

        document.dispatchEvent(new CustomEvent('langchange', { detail: { lang: current } }));
    }

    function remember(lang) {
        try {
            localStorage.setItem(LANG_KEY, lang);
        } catch (e) { /* 隐私模式下写不进去就只影响本次会话 */ }
    }

    function syncUrl(lang) {
        if (!window.history || !history.replaceState) return;
        try {
            var url = new URL(window.location.href);
            if (lang === FALLBACK_LANG) url.searchParams.delete('lang');
            else url.searchParams.set('lang', lang);
            history.replaceState(history.state, '', url.pathname + url.search + url.hash);
        } catch (e) { /* 老浏览器忽略 */ }
    }

    // 用户主动切换：记住选择并同步到地址栏，方便直接分享对应语言的链接
    function setLang(lang) {
        var next = normalize(lang) || FALLBACK_LANG;
        if (next === current) return;
        remember(next);
        syncUrl(next);
        apply(next);
    }

    function init() {
        apply(detect());

        each('[data-lang]', function (btn) {
            btn.addEventListener('click', function () {
                setLang(btn.getAttribute('data-lang'));
            });
        });
    }

    window.I18N = {
        t: t,
        apply: apply,
        setLang: setLang,
        getLang: function () { return current; },
        langs: LANGS.slice()
    };

    // 脚本以 defer 加载：此时 DOM 已解析完，可直接替换文案
    init();
})();
