/* ============================================================
   ewbang · 多因素身份验证 MFA —— 交互逻辑
   ============================================================ */

// ============================================
// 常量与状态
// ============================================
// 所有面向用户的文案统一走 i18n 字典（static/js/i18n.js）；
// 字典缺失该键时返回键名本身，便于开发时一眼看出漏翻。
function t(key, vars) {
    return window.I18N ? window.I18N.t(key, vars) : key;
}

var STORAGE_KEY = 'mfaTotpAccounts';
var REMEMBER_KEY = 'mfaTotpRememberDevice';
var current = null;           // 当前解析出的认证信息
var savedAccounts = [];       // 本地记住的账号
var lastCode = '';            // 上一次渲染的验证码，避免无谓重绘
var copyTimer = null;
var editingIndex = -1;        // 正在重命名的账号下标
var justPasted = false;       // 刚刚粘贴过：粘贴内容是完整的，可立即保存
var deleteState = null;       // 待确认删除的账号 { account, trigger }

var DEFAULT_PARAMS = { period: 30, digits: 6, algorithm: 'SHA-1' };

// 存储层的默认 label 保持固定值：它们参与 accountKey 去重，翻译只发生在展示时。
// 改动这两个常量会让老数据的去重键变化，因此仅用于比对，不要写回存储。
var LABEL_MANUAL = '手动输入的密钥';
var LABEL_UNNAMED = '未命名账号';
// 各语言下这两个默认 label 的展示文案：导入旧文件时不把它们当成用户自定义名称
var DEFAULT_NAME_TEXTS = ['未命名账号', '手动输入的密钥', 'Unnamed account', 'Manually entered secret'];

// ============================================
// Toast
// ============================================
function showToast(message, type, duration) {
    type = type || 'default';
    duration = duration || 2500;
    var container = document.getElementById('toast-container');
    if (!container) return;
    var toast = document.createElement('div');
    toast.className = 'toast' + (type !== 'default' ? ' toast-' + type : '');
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(function () {
        toast.classList.add('toast-out');
        setTimeout(function () {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 300);
    }, duration);
}

// ============================================
// 工具函数
// ============================================
function el(id) {
    return document.getElementById(id);
}

// ============================================
// Base32 解码（RFC 4648）
// ============================================
var B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input) {
    // 只忽略 RFC 4648 允许的空白分隔、连字符和填充符，其他字符必须报错，
    // 否则把 0/O 之类的输入静默删掉会生成一个错误的密钥。
    var clean = input.toUpperCase().replace(/[\s\-=]/g, '');
    if (!clean) throw new Error(t('err.secretEmpty'));
    if (/[^A-Z2-7]/.test(clean)) throw new Error(t('err.secretChars'));

    var bits = '';
    for (var i = 0; i < clean.length; i++) {
        var idx = B32_ALPHABET.indexOf(clean[i]);
        bits += idx.toString(2).padStart(5, '0');
    }
    var byteLen = Math.floor(bits.length / 8);
    if (byteLen < 1) throw new Error(t('err.secretShort'));
    var bytes = new Uint8Array(byteLen);
    for (var b = 0; b < byteLen; b++) {
        bytes[b] = parseInt(bits.slice(b * 8, b * 8 + 8), 2);
    }
    return bytes;
}

// ============================================
// otpauth:// 链接解析
// ============================================
function parseOtpauth(uri) {
    var m = uri.match(/^otpauth:\/\/([^/]+)\/([^?]+)\?(.*)$/i);
    if (!m) throw new Error(t('err.otpauthFormat'));

    var type = m[1].toLowerCase();
    if (type !== 'totp') throw new Error(t('err.otpauthType'));

    var label = decodeURIComponent(m[2] || '');
    var query = {};
    m[3].split('&').forEach(function (kv) {
        if (!kv) return;
        var pair = kv.split('=');
        query[decodeURIComponent(pair[0]).toLowerCase()] = decodeURIComponent(pair[1] || '');
    });

    if (!query.secret) throw new Error(t('err.otpauthSecret'));

    var secret = String(query.secret).replace(/[\s\-=]/g, '').toUpperCase();
    try {
        base32Decode(secret);
    } catch (e) {
        throw new Error(t('err.otpauthSecretBad'));
    }

    var issuer = query.issuer || '';
    // label 形如 "Issuer:Account"
    if (label.indexOf(':') > -1) {
        var parts = label.split(':');
        if (!issuer) issuer = parts[0];
        label = parts[1];
    }

    return {
        secret: secret,
        label: (label || '').trim() || LABEL_UNNAMED,
        issuer: issuer.trim(),
        period: normalizePeriod(query.period),
        digits: normalizeDigits(query.digits),
        algorithm: normalizeAlgorithm(query.algorithm)
    };
}

function normalizeAlgorithm(name) {
    var map = {
        'SHA1': 'SHA-1', 'SHA-1': 'SHA-1',
        'SHA256': 'SHA-256', 'SHA-256': 'SHA-256',
        'SHA512': 'SHA-512', 'SHA-512': 'SHA-512'
    };
    return map[String(name || 'SHA1').toUpperCase()] || 'SHA-1';
}

function normalizePeriod(value) {
    var period = parseInt(value, 10);
    if (!period || period < 1 || period > 600) return DEFAULT_PARAMS.period;
    return period;
}

function normalizeDigits(value) {
    var digits = parseInt(value, 10);
    return digits === 6 || digits === 8 ? digits : DEFAULT_PARAMS.digits;
}

function parseInput(raw) {
    var text = (raw || '').trim();
    if (!text) throw new Error(t('err.inputEmpty'));

    if (/^otpauth:\/\//i.test(text)) {
        return parseOtpauth(text);
    }
    // 纯密钥
    base32Decode(text); // 校验合法性
    return {
        secret: text.replace(/[\s\-=]/g, '').toUpperCase(),
        label: LABEL_MANUAL,
        issuer: '',
        period: DEFAULT_PARAMS.period,
        digits: DEFAULT_PARAMS.digits,
        algorithm: DEFAULT_PARAMS.algorithm
    };
}

// ============================================
// TOTP 计算（RFC 6238，Web Crypto HMAC）
// ============================================
// 以账号对象为 key 缓存 CryptoKey，避免每秒重新 Base32 解码和 importKey；
// 账号参数被原地修改时，用签名判断缓存是否仍然有效。
var totpKeyCache = new WeakMap();
var totpCodeCache = new WeakMap();

function importTotpKey(account) {
    var algorithm = account.algorithm || DEFAULT_PARAMS.algorithm;
    var sig = algorithm + '|' + account.secret;
    var cached = totpKeyCache.get(account);
    if (cached && cached.sig === sig) return cached.promise;

    if (!window.crypto || !crypto.subtle) {
        return Promise.reject(new Error(t('err.noCrypto')));
    }

    var rawKey;
    try {
        rawKey = base32Decode(account.secret);
    } catch (e) {
        return Promise.reject(e);
    }

    var promise;
    try {
        promise = crypto.subtle.importKey(
            'raw',
            rawKey,
            { name: 'HMAC', hash: algorithm },
            false,
            ['sign']
        );
    } catch (e) {
        return Promise.reject(e);
    }

    totpKeyCache.set(account, { sig: sig, promise: promise });
    return promise;
}

function totp(account, timestamp) {
    var period = normalizePeriod(account.period);
    var digits = normalizeDigits(account.digits);
    var algorithm = account.algorithm || DEFAULT_PARAMS.algorithm;
    var counter = Math.floor(timestamp / 1000 / period);
    var sig = algorithm + '|' + account.secret + '|' + counter + '|' + digits;

    var cachedCode = totpCodeCache.get(account);
    if (cachedCode && cachedCode.sig === sig) return Promise.resolve(cachedCode.code);

    var timeBuf = new ArrayBuffer(8);
    var view = new DataView(timeBuf);
    view.setUint32(0, Math.floor(counter / 0x100000000));
    view.setUint32(4, counter >>> 0);

    return importTotpKey(account).then(function (key) {
        return crypto.subtle.sign('HMAC', key, timeBuf);
    }).then(function (hmac) {
        var bytes = new Uint8Array(hmac);
        var offset = bytes[bytes.length - 1] & 0x0f;
        var binary = ((bytes[offset] & 0x7f) << 24) |
            (bytes[offset + 1] << 16) |
            (bytes[offset + 2] << 8) |
            bytes[offset + 3];
        var otp = binary % Math.pow(10, digits);
        var code = String(otp).padStart(digits, '0');
        totpCodeCache.set(account, { sig: sig, code: code });
        return code;
    });
}

// ============================================
// 本地历史（localStorage）
// ============================================
function loadSaved() {
    var raw = null;
    try {
        raw = localStorage.getItem(STORAGE_KEY);
    } catch (e) {
        savedAccounts = [];
        return;
    }
    if (!raw) {
        savedAccounts = [];
        return;
    }

    try {
        var data = JSON.parse(raw);
        if (!Array.isArray(data)) throw new Error('数据结构异常');
        // 只保留结构完整的记录，一条脏数据不该让整张列表失效；
        // 同时把旧版本可能带空格/小写/非法参数的记录规范化。
        savedAccounts = data.filter(function (item) {
            return item && typeof item === 'object' && typeof item.secret === 'string' && item.secret;
        }).map(function (item) {
            item.secret = String(item.secret).replace(/[\s\-=]/g, '').toUpperCase();
            item.period = normalizePeriod(item.period);
            item.digits = normalizeDigits(item.digits);
            item.algorithm = normalizeAlgorithm(item.algorithm);
            return item;
        }).filter(function (item) {
            return item.secret;
        });
    } catch (e) {
        savedAccounts = [];
        // 读取失败时先把原始内容备份，避免之后任意一次写入把历史密钥整体覆盖
        try {
            localStorage.setItem(STORAGE_KEY + '__backup', raw);
        } catch (err) { }
        window.setTimeout(function () {
            showToast(t('toast.storageRead', { key: STORAGE_KEY + '__backup' }), 'error', 7000);
        }, 0);
    }
}

function persistSaved() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(savedAccounts));
    } catch (e) {
        showToast(t('toast.storageWrite', { msg: e.message }), 'error');
    }
}

// 「记住这台设备」是持久偏好：关掉后刷新页面仍然保持关闭
function loadSettings() {
    var box = el('saveHistory');
    if (!box) return;
    try {
        var saved = localStorage.getItem(REMEMBER_KEY);
        if (saved === '0') box.checked = false;
        else if (saved === '1') box.checked = true;
    } catch (e) { }

    box.addEventListener('change', function () {
        try {
            if (this.checked && current) commitSave(current);
            localStorage.setItem(REMEMBER_KEY, this.checked ? '1' : '0');
        } catch (e) {
            showToast(t('toast.rememberFail'), 'error');
        }
    });
}

function accountKey(a) {
    // 用真实 label 参与去重：两个默认占位名（未命名 / 手动输入）在不同版本、
    // 不同语言下写法可能不同，但它们代表的是"用户没起名"，不应因此产生重复条目。
    return (a.issuer || '') + '|' + rawLabel(a) + '|' + a.secret;
}

function addToSaved(account) {
    if (!el('saveHistory').checked) return false;

    var key = accountKey(account);
    var existing = null;
    savedAccounts.forEach(function (item) {
        if (!existing && accountKey(item) === key) existing = item;
    });

    // 同一个密钥再次导入：只同步参数，既不覆盖已有条目，也不新增重复条目
    if (existing) {
        var changed = existing.period !== account.period ||
            existing.digits !== account.digits ||
            existing.algorithm !== account.algorithm;
        if (changed) {
            existing.period = account.period;
            existing.digits = account.digits;
            existing.algorithm = account.algorithm;
            persistSaved();
        }
        return changed;
    }

    savedAccounts.push({
        secret: account.secret,
        label: account.label,
        issuer: account.issuer,
        period: account.period,
        digits: account.digits,
        algorithm: account.algorithm
    });
    persistSaved();
    return true;
}

// ============================================
// 渲染：验证码数字
// ============================================
var ringCircumference = 2 * Math.PI * 18;       // 主面板倒计时圆环（r=18）

function renderDigits(box, code, digits) {
    var total = code ? code.length : normalizeDigits(digits);
    var half = Math.ceil(total / 2);
    var chars = code ? code.split('') : new Array(total).fill('–');

    box.dataset.digits = total;
    box.innerHTML = '';
    box.classList.toggle('placeholder', !code);

    for (var g = 0; g < 2; g++) {
        var from = g === 0 ? 0 : half;
        var to = g === 0 ? half : total;
        if (from >= to) continue;

        var group = document.createElement('span');
        group.className = 'digit-group';

        for (var i = from; i < to; i++) {
            var cell = document.createElement('span');
            cell.className = 'digit' + (code ? '' : ' is-empty');
            cell.textContent = chars[i];
            group.appendChild(cell);
        }
        box.appendChild(group);
    }
}

// 真实 label：导出与展示时把两个默认占位值视为“没有 label”
function rawLabel(account) {
    var label = (account.label || '').trim();
    return (label === LABEL_MANUAL || label === LABEL_UNNAMED) ? '' : label;
}

// 账号显示名：优先用户自定义名称；默认 label 按当前语言翻译
function displayName(account) {
    var custom = (account.customName || '').trim();
    if (custom) return custom;
    var label = rawLabel(account);
    if (label) return label;
    return t(account.label === LABEL_MANUAL ? 'account.manual' : 'account.unnamed');
}

function initialOf(account) {
    var source = displayName(account);
    return source.charAt(0) || 'M';
}

// 找到与当前密钥对应的已保存账号
function findSaved(account) {
    if (!account) return null;
    var key = accountKey(account);
    var bySecret = null;
    var matches = 0;
    for (var i = 0; i < savedAccounts.length; i++) {
        var item = savedAccounts[i];
        if (accountKey(item) === key) return item;
        // 只粘贴了纯密钥时没有 label / issuer，退化为按密钥匹配，便于显示账号名
        if (item.secret === account.secret && !account.issuer && !rawLabel(account)) {
            bySecret = item;
            matches++;
        }
    }
    return matches === 1 ? bySecret : null;
}

// 更新验证码卡片右上角的当前账号标识
function updateOwner() {
    var chip = el('codeOwner');
    if (!current) {
        chip.hidden = true;
        chip.textContent = '';
        return;
    }
    var saved = findSaved(current);
    var name = saved ? displayName(saved) : displayName(current);
    var issuer = current.issuer || (saved && saved.issuer) || '';
    chip.textContent = issuer && issuer !== name ? name + ' · ' + issuer : name;
    chip.title = chip.textContent;
    chip.hidden = false;
}

function renderSavedList() {
    var list = el('savedList');
    var countEl = el('savedCount');
    var clearBtn = el('clearBtn');
    list.innerHTML = '';

    countEl.textContent = String(savedAccounts.length);
    clearBtn.disabled = savedAccounts.length === 0;
    // 空列表时“清空”没有意义，直接收起
    clearBtn.hidden = savedAccounts.length === 0;

    var exportBtn = el('exportBtn');
    if (exportBtn) {
        exportBtn.disabled = !savedAccounts.length;
        exportBtn.title = savedAccounts.length ? t('export.menuTitle') : t('export.menuTitleEmpty');
    }
    // 导入入口始终可用。
    Array.prototype.forEach.call(document.querySelectorAll('#exportMenu [data-format]'), function (item) {
        item.disabled = savedAccounts.length === 0;
    });
    if (!savedAccounts.length) closeExportMenu();

    if (!savedAccounts.length) {
        var empty = document.createElement('div');
        empty.className = 'saved-empty';
        empty.innerHTML =
            '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M8 10h8M8 14h5"/></svg>' +
            '<strong>' + t('list.empty.title') + '</strong>' +
            '<span>' + t('list.empty.desc') + '</span>';

        var importLink = document.createElement('button');
        importLink.className = 'empty-import';
        importLink.type = 'button';
        importLink.textContent = t('list.empty.import');
        importLink.addEventListener('click', function () {
            el('importFileInput').value = '';
            el('importFileInput').click();
        });
        empty.appendChild(importLink);

        list.appendChild(empty);
        return;
    }

    savedAccounts.forEach(function (account, index) {
        var editing = index === editingIndex;
        var label = displayName(account);

        var item = document.createElement('div');
        item.className = 'saved-item' + (editing ? ' editing' : '');

        var avatar = document.createElement('span');
        avatar.className = 'saved-avatar';
        avatar.textContent = initialOf(account);

        var meta = document.createElement('div');
        meta.className = 'saved-meta';

        if (editing) {
            var nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.className = 'saved-name-input';
            nameInput.id = 'saved-name-input-' + index;
            nameInput.value = label;
            nameInput.maxLength = 40;
            nameInput.setAttribute('aria-label', t('list.renameAria'));
            nameInput.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    commitRename(index);
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelRename();
                }
            });
            // 点击页面其他位置视为保存
            nameInput.addEventListener('blur', function () {
                commitRename(index);
            });
            meta.appendChild(nameInput);

            var tip = document.createElement('div');
            tip.className = 'saved-issuer';
            tip.textContent = t('list.renameHint');
            meta.appendChild(tip);
        } else {
            var name = document.createElement('div');
            name.className = 'saved-name';
            name.textContent = label;
            name.title = label;
            var issuer = document.createElement('div');
            issuer.className = 'saved-issuer';
            issuer.textContent = account.issuer || t('list.issuerFallback');
            meta.appendChild(name);
            if (account.issuer && account.issuer !== label) meta.appendChild(issuer);
        }

        var code = document.createElement('div');
        code.className = 'saved-code';
        code.id = 'saved-code-' + index;
        renderDigits(code, null, account.digits);

        var codeCell = document.createElement('div');
        codeCell.className = 'saved-code-cell';
        codeCell.appendChild(code);
        codeCell.appendChild(buildRowTimer(account, index));

        var actions = document.createElement('div');
        actions.className = 'saved-actions';

        if (editing) {
            actions.appendChild(iconButton('confirm', ICON_CHECK, t('act.save'), function () {
                commitRename(index);
            }));
            actions.appendChild(iconButton('cancel', ICON_X, t('act.cancelRename'), function () {
                cancelRename();
            }));
        } else {
            var rowCopyBtn = iconButton('', ICON_COPY, t('act.copy'), function () {
                copySavedCode(rowCopyBtn, code.textContent);
            });
            // 稳定的动作标识：删除后的焦点交接不能依赖会随语言变化的 aria-label
            rowCopyBtn.dataset.act = 'copy';
            actions.appendChild(rowCopyBtn);
            var qrBtn = iconButton('', el('showQrBtn').innerHTML, t('qr.show') + ' · ' + label, function () {
                this.focus({ preventScroll: true });
                showAccountQr(account);
            });
            qrBtn.setAttribute('aria-haspopup', 'dialog');
            qrBtn.setAttribute('aria-controls', 'accountQr');
            actions.appendChild(qrBtn);
            var more = document.createElement('details');
            more.name = 'account-options';
            var toggle = document.createElement('summary');
            toggle.title = t('ui.more');
            toggle.setAttribute('aria-label', t('ui.more') + ' · ' + label);
            toggle.textContent = '⋮';
            more.appendChild(toggle);
            var menu = document.createElement('div');
            menu.className = 'row-menu';
            var rename = iconButton('', ICON_PENCIL, t('act.rename'), function () {
                startRename(index);
            });
            rename.append(t('act.rename'));
            var remove = iconButton('danger', ICON_TRASH, t('act.delete'), function () {
                more.open = false;
                openDeleteDialog(account, toggle);
            });
            remove.append(t('act.delete'));
            menu.append(rename, remove);
            more.appendChild(menu);
            actions.appendChild(more);
        }

        item.appendChild(avatar);
        item.appendChild(meta);
        item.appendChild(codeCell);
        item.appendChild(actions);
        list.appendChild(item);
    });

    updateRowTimers(Date.now());
}

// ============================================
// 重命名
// ============================================
var ICON_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
var ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
var ICON_PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
var ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
var ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';

function iconButton(extraClass, icon, label, onClick) {
    var btn = document.createElement('button');
    btn.className = 'icon-btn' + (extraClass ? ' ' + extraClass : '');
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = icon;
    // 避免按下时输入框失焦，导致尚未点击就提交
    btn.addEventListener('mousedown', function (e) {
        e.preventDefault();
    });
    btn.addEventListener('click', onClick);
    return btn;
}

function startRename(index) {
    editingIndex = index;
    renderSavedList();
    var input = el('saved-name-input-' + index);
    if (input) {
        input.focus();
        input.select();
    }
}

function commitRename(index) {
    if (editingIndex !== index) return;
    var input = el('saved-name-input-' + index);
    var value = input ? input.value.trim() : '';
    var account = savedAccounts[index];
    editingIndex = -1;

    if (!account) {
        renderSavedList();
        return;
    }
    if (!value) {
        renderSavedList();
        showToast(t('toast.nameEmpty'), 'warn');
        return;
    }
    if (value === (account.label || '').trim()) {
        delete account.customName;
    } else {
        account.customName = value;
    }
    persistSaved();
    renderSavedList();
    updateOwner();
    showToast(t('toast.renamed', { name: value }));
}

function cancelRename() {
    if (editingIndex === -1) return;
    editingIndex = -1;
    renderSavedList();
}

// ============================================
// 状态渲染
// ============================================
function showError(msg) {
    el('fieldErrorText').textContent = msg;
    el('fieldError').classList.add('show');
    el('secretInput').classList.add('invalid');
}

function clearError() {
    el('fieldError').classList.remove('show');
    el('secretInput').classList.remove('invalid');
}

function applyInput(options) {
    clearError();
    el('inputClear').hidden = !el('secretInput').value;
    var raw = el('secretInput').value;
    clearTimeout(copyTimer);
    el('copyBtn').classList.remove('copied');
    el('copyLabel').textContent = t('copy.label');
    var account;
    try {
        account = parseInput(raw);
    } catch (e) {
        current = null;
        lastCode = '';
        resetCodePanel();
        if ((raw || '').trim()) showError(e.message);
        return;
    }
    current = account;
    el('example').hidden = true;
    el('copyBtn').disabled = true;
    el('showQrBtn').disabled = true;

    // 只有“一次到位”的内容才自动入库：
    // 粘贴、二维码、otpauth 链接，或调用方显式要求。
    // 手动逐字输入不按时间自动保存——否则中途停顿会把 "MFRG…" 这类半截密钥记成账号。
    var viaLink = /^otpauth:\/\//i.test(raw.trim());
    var savedChanged = false;
    if (viaLink || (options && options.immediate) || justPasted) {
        savedChanged = addToSaved(account);
    }

    updateOwner();
    // 只有列表内容真的变化时才重建；逐字输入不再反复重建整张列表
    if (savedChanged && editingIndex === -1) renderSavedList();
    refresh();
}

// 手动输入的密钥：Enter / 失焦时视为输入完成，再写入本地历史
function commitSave(account) {
    if (!account) return;
    var changed = addToSaved(account);
    if (changed && editingIndex === -1) renderSavedList();
}

function resetCodePanel() {
    el('codePanel').classList.add('empty');
    el('copyBtn').disabled = true;
    el('showQrBtn').disabled = true;
    var demo = !el('secretInput').value.trim();
    el('example').hidden = !demo;
    el('codeMeta').textContent = demo ? t('code.meta', { n: DEFAULT_PARAMS.period }) : t('code.note.empty');
    el('ringText').textContent = demo ? '24' : '--';
    el('ringFill').style.strokeDashoffset = ringCircumference * (demo ? 0.2 : 1);
    el('codePanel').classList.remove('is-soon');
    el('codeOwner').hidden = true;
    delete el('copyBtn').dataset.code;
    renderDigits(el('codeValue'), demo ? '382916' : null);
}

// ============================================
// 定时刷新验证码 + 倒计时
// ============================================
// 行内倒计时：按该账号自己的周期计算，周期不同的账号也不会互相干扰
function buildRowTimer(account, index) {
    var period = normalizePeriod(account.period);
    var box = document.createElement('span');
    box.className = 'saved-timer';
    box.id = 'row-timer-' + index;
    box.title = t('timer.every', { n: period });
    box.innerHTML =
        '<b class="st-num">' + period + '</b>' +
        '<i class="st-unit">s</i>';
    return box;
}

function updateRowTimers(now) {
    var secs = Math.floor(now / 1000);
    savedAccounts.forEach(function (acc, index) {
        var box = el('row-timer-' + index);
        if (!box) return;

        var period = normalizePeriod(acc.period);
        var remaining = period - (secs % period);

        var num = box.querySelector('.st-num');
        if (num && num.textContent !== String(remaining)) {
            num.textContent = String(remaining);
        }

        box.style.setProperty('--left', (remaining / period * 100) + '%');
        box.classList.toggle('is-soon', remaining <= 5);
        box.title = t('timer.left', { n: remaining });
    });
}

// 用同一次采样驱动时间显示、所有账号的 TOTP 和倒计时。
function renderClock(now) {
    var date = new Date(now);
    var iso = date.toISOString();
    var offset = -date.getTimezoneOffset();
    var minutes = Math.abs(offset);
    var zone = (offset < 0 ? '-' : '+') + pad2(Math.floor(minutes / 60)) + ':' + pad2(minutes % 60);
    var local = el('localTime');
    local.dateTime = iso;
    local.textContent = date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) +
        ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
    el('utcOffset').textContent = 'UTC' + zone;
    el('utcTime').dateTime = iso;
    el('utcTime').textContent = iso.slice(0, 19).replace('T', ' ');
    el('unixTime').textContent = Math.floor(now / 1000);
}

function refresh() {
    var now = Date.now();
    renderClock(now);
    var period = current ? normalizePeriod(current.period) : DEFAULT_PARAMS.period;
    var elapsed = Math.floor(now / 1000) % period;
    var remaining = period - elapsed;

    // 倒计时（仅在已解析密钥时启用以避免误导）
    if (current) {
        el('ringText').textContent = remaining;
        var fill = el('ringFill');
        if (fill) {
            fill.style.strokeDashoffset =
                (ringCircumference * (1 - remaining / period)).toFixed(2);
        }
        el('codeMeta').textContent = t('code.meta', { n: period });
        // 最后 5 秒转为警示色，提醒尽快填写
        el('codePanel').classList.toggle('is-soon', remaining <= 5);
    } else {
        el('codePanel').classList.remove('is-soon');
    }

    updateRowTimers(now);

    // 已保存账号：无论是否输入密钥都持续刷新
    savedAccounts.forEach(function (acc, index) {
        totp(acc, now).then(function (code) {
            // 异步返回前列表可能被删除/导入重排，先确认这个下标仍是同一个账号
            if (savedAccounts[index] !== acc) return;
            var node = el('saved-code-' + index);
            if (!node) return;
            if (code && node.textContent !== code) renderDigits(node, code);
        }).catch(function () { });
    });

    // 当前验证码
    if (current) {
        var account = current;
        totp(account, now).then(function (code) {
            if (account !== current) return;
            if (code !== lastCode) {
                lastCode = code;
                renderDigits(el('codeValue'), code);
                el('codePanel').classList.remove('empty');
            }
            var btn = el('copyBtn');
            btn.disabled = false;
            el('showQrBtn').disabled = false;
            btn.dataset.code = code;
        }).catch(function (e) {
            if (account !== current) return;
            lastCode = '';
            current = null;
            resetCodePanel();
            showError(e.message);
        });
    }
}

// ============================================
// 复制
// ============================================
function flashCopied() {
    var btn = el('copyBtn');
    var label = el('copyLabel');
    btn.classList.add('copied');
    label.textContent = t('copy.copied');
    clearTimeout(copyTimer);
    copyTimer = setTimeout(function () {
        btn.classList.remove('copied');
        label.textContent = t('copy.label');
    }, 1600);
}

// 列表内的小图标按钮：短暂变成对勾，让反馈落在被点的那一个上
function flashIconDone(btn) {
    if (!btn) return;
    if (!btn._iconHtml) btn._iconHtml = btn.innerHTML;
    btn.innerHTML = ICON_CHECK;
    btn.classList.add('is-done');
    clearTimeout(btn._doneTimer);
    btn._doneTimer = setTimeout(function () {
        btn.innerHTML = btn._iconHtml;
        btn._iconHtml = '';
        btn.classList.remove('is-done');
    }, 1400);
}

// 统一的剪贴板写入，成功与否由调用方决定如何反馈
function writeClipboard(text, onDone) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(onDone).catch(function () {
            if (legacyCopy(text)) onDone();
            else showToast(t('toast.copyFail'), 'error');
        });
    } else if (legacyCopy(text)) {
        onDone();
    } else {
        showToast(t('toast.copyFail'), 'error');
    }
}

// 主面板「复制验证码」：只有它自己会变成「已复制」
function copyText(text) {
    writeClipboard(text, function () {
        showToast(t('toast.copied'), 'success');
        flashCopied();
    });
}

// 已保存账号行内的复制按钮：反馈只作用在被点的图标上
function copySavedCode(btn, raw) {
    var text = (raw || '').replace(/\s/g, '');
    if (!/^(?:\d{6}|\d{8})$/.test(text)) {
        showToast(t('toast.codePending'), 'error');
        return;
    }
    writeClipboard(text, function () {
        showToast(t('toast.copied'), 'success');
        flashIconDone(btn);
    });
}

el('copyBtn').addEventListener('click', function () {
    copyText(this.dataset.code || '');
});

// ============================================
// 二维码图片识别（上传 / 粘贴）
// ============================================
// jsQR 只在首次识别二维码时按需加载，避免每个访客都为 130KB 的解码库买单。
var QR_LIB_SRC = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js';
var QR_LIB_SRI = 'sha384-hStSInNIZ8ljtOVrmrgf7zdHMapaLBWoSnPTtF0nzsybp4+LuhDz6sHuEVpWIX8o';
var qrLibPromise = null;
var qrLoadingNotified = false;

function loadQrLib() {
    if (typeof window.jsQR === 'function') return Promise.resolve(window.jsQR);
    if (qrLibPromise) return qrLibPromise;

    if (!qrLoadingNotified) {
        qrLoadingNotified = true;
        showToast(t('toast.loadQr'), 'default', 1800);
    }

    qrLibPromise = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.src = QR_LIB_SRC;
        script.integrity = QR_LIB_SRI;
        script.crossOrigin = 'anonymous';
        script.async = true;
        script.onload = function () {
            if (typeof window.jsQR === 'function') resolve(window.jsQR);
            else reject(new Error('jsQR 未初始化'));
        };
        script.onerror = function () {
            reject(new Error('jsQR 加载失败'));
        };
        document.head.appendChild(script);
    }).catch(function (err) {
        // 允许网络恢复后重试，并重新给出加载提示
        qrLibPromise = null;
        qrLoadingNotified = false;
        throw err;
    });

    return qrLibPromise;
}

function decodeImageFile(file) {
    if (!file) return;

    loadQrLib().then(function () {
        var reader = new FileReader();
        reader.onload = function (e) {
            var img = new Image();
            img.onload = function () {
                var canvas = document.createElement('canvas');
                canvas.width = img.width;
                canvas.height = img.height;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0);
                var data = ctx.getImageData(0, 0, canvas.width, canvas.height);
                var result;
                try {
                    result = jsQR(data.data, data.width, data.height);
                } catch (err) {
                    showError(t('err.qrDecode'));
                    return;
                }
                if (result && result.data) {
                    setQrMode(false);
                    el('secretInput').value = result.data;
                    applyInput({ immediate: true });
                    if (current) showToast(t('toast.qrOk'), 'success');
                } else {
                    showError(t('err.qrNotFound'));
                }
            };
            img.onerror = function () {
                showError(t('err.imageRead'));
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }).catch(function () {
        showToast(t('err.qrLib'), 'error');
    });
}

el('uploadBtn').addEventListener('click', function () {
    el('fileInput').click();
});

el('fileInput').addEventListener('change', function () {
    if (this.files && this.files[0]) decodeImageFile(this.files[0]);
    this.value = '';
});

window.addEventListener('paste', function (e) {
    if (el('tool').hidden || qrDialog.open || document.body.classList.contains('modal-open')) return;
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (var i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') === 0) {
            e.preventDefault();
            decodeImageFile(items[i].getAsFile());
            return;
        }
    }
});

// ============================================
// 导出密钥列表
// ============================================
function pad2(n) {
    return n < 10 ? '0' + n : String(n);
}

function fileStamp() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
        '-' + pad2(d.getHours()) + pad2(d.getMinutes());
}

function accountOtpauth(account) {
    var issuer = account.issuer || '';
    // 默认占位名不写进链接，避免把界面的语言带进 otpauth:// 路径
    var label = rawLabel(account) || 'account';
    var path = (issuer ? encodeURIComponent(issuer) + ':' : '') + encodeURIComponent(label);
    var params = [
        'secret=' + encodeURIComponent(account.secret),
        'digits=' + (account.digits || 6),
        'period=' + (account.period || 30),
        'algorithm=' + String(account.algorithm || 'SHA-1').replace('-', '')
    ];
    if (issuer) params.push('issuer=' + encodeURIComponent(issuer));
    return 'otpauth://totp/' + path + '?' + params.join('&');
}

// 仅在用户打开弹窗时编码，保留四个模块的白边供扫描器定位。
var qrDialog = el('accountQr');
var qrSource = null;
function drawAccountQr(canvas, account) {
    var qr = qrcode(0, 'M');
    qr.addData(accountOtpauth(account));
    qr.make();
    var scale = 6;
    canvas.width = canvas.height = (qr.getModuleCount() + 8) * scale;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(4 * scale, 4 * scale);
    qr.renderTo2dContext(ctx, scale);
}

function refreshAccountQr() {
    if (!qrSource || !qrDialog.open) return;
    var canvas = el('qrCanvas');
    // otpauth 用半角冒号分隔平台和账号，名称内的冒号改用全角。
    var issuer = el('qrIssuer').value.trim().replace(/:/g, '：');
    var label = el('qrAccount').value.trim().replace(/:/g, '：');
    try {
        drawAccountQr(canvas, Object.assign({}, qrSource, { issuer: issuer, label: label }));
        canvas.hidden = false;
        el('qrError').hidden = true;
    } catch (err) {
        canvas.width = 0;
        canvas.hidden = true;
        el('qrError').hidden = false;
    }
}

function showAccountQr(account, names) {
    if (!account || qrDialog.open) return;
    qrSource = account;
    names = names || account;
    var name = (names.customName || '').trim() || rawLabel(names);
    // 部分验证器主要显示 issuer。没有原平台时用非邮箱的本地名称补充。
    el('qrIssuer').value = names.issuer || (name.includes('@') ? '' : name);
    el('qrAccount').value = name;
    qrDialog.showModal();
    refreshAccountQr();
}

function clearAccountQr() {
    qrSource = null;
    el('qrCanvas').width = 0;
    el('qrAccount').value = '';
    el('qrIssuer').value = '';
}

el('qrIssuer').addEventListener('input', refreshAccountQr);
el('qrAccount').addEventListener('input', refreshAccountQr);
el('showQrBtn').addEventListener('click', function () {
    if (!current) return;
    showAccountQr(current, findSaved(current));
});
qrDialog.addEventListener('close', clearAccountQr);
qrDialog.addEventListener('click', function (event) {
    if (event.target !== qrDialog) return;
    var rect = qrDialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) qrDialog.close();
});
window.addEventListener('pagehide', function () {
    if (qrDialog.open) qrDialog.close();
});

function downloadFile(filename, text, mime) {
    try {
        var blob = new Blob([text], { type: mime });
        var url = URL.createObjectURL(blob);
        var link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () {
            URL.revokeObjectURL(url);
        }, 2000);
        return true;
    } catch (e) {
        showToast(t('err.export', { msg: e.message }), 'error');
        return false;
    }
}

function exportJson() {
    var payload = {
        app: 'ewbang MFA',
        version: 1,
        exportedAt: new Date().toISOString(),
        count: savedAccounts.length,
        accounts: savedAccounts.map(function (a) {
            return {
                name: displayName(a),
                customName: (a.customName || '').trim(),
                issuer: a.issuer || '',
                label: rawLabel(a),
                manual: a.label === LABEL_MANUAL,
                secret: a.secret,
                algorithm: a.algorithm || 'SHA-1',
                digits: a.digits || 6,
                period: a.period || 30,
                otpauth: accountOtpauth(a)
            };
        })
    };
    var ok = downloadFile(
        'mfa-secrets-' + fileStamp() + '.json',
        JSON.stringify(payload, null, 2),
        'application/json;charset=utf-8'
    );
    if (ok) showToast(t('toast.exportedJson', { n: savedAccounts.length }), 'success');
}

function csvCell(value) {
    var s = (value === null || value === undefined) ? '' : String(value);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportCsv() {
    var rows = [t('csv.headers').split(',')];
    savedAccounts.forEach(function (a) {
        rows.push([
            displayName(a),
            a.issuer || '',
            rawLabel(a),
            a.secret,
            a.algorithm || 'SHA-1',
            a.digits || 6,
            a.period || 30,
            accountOtpauth(a)
        ]);
    });
    // BOM 让 Excel 正确识别 UTF-8 中文
    var csv = '\ufeff' + rows.map(function (row) {
        return row.map(csvCell).join(',');
    }).join('\r\n');
    var ok = downloadFile(
        'mfa-secrets-' + fileStamp() + '.csv',
        csv,
        'text/csv;charset=utf-8'
    );
    if (ok) showToast(t('toast.exportedCsv', { n: savedAccounts.length }), 'success');
}

// 降级方案：返回是否成功，提示交给调用方
function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try {
        ok = document.execCommand('copy');
    } catch (e) {
        ok = false;
    }
    document.body.removeChild(ta);
    return ok;
}

function copyPlain(text, okMsg) {
    writeClipboard(text, function () {
        showToast(okMsg, 'success');
    });
}

function copyOtpauth() {
    var text = savedAccounts.map(accountOtpauth).join('\n');
    copyPlain(text, t('toast.copiedOtpauth', { n: savedAccounts.length }));
}

// ============================================
// 导入 JSON 备份
// ============================================
var importState = null;       // { accounts, dup, newCount, invalid }

// 把外部记录规范化为本页的账号结构；不可用的条目返回 null
function normalizeImported(raw) {
    if (typeof raw === 'string') {
        if (!/^otpauth:\/\//i.test(raw.trim())) return null;
        try {
            raw = parseOtpauth(raw.trim());
        } catch (e) {
            return null;
        }
    }
    if (!raw || typeof raw !== 'object') return null;

    var secret = String(raw.secret || '').replace(/[\s\-=]/g, '').toUpperCase();
    if (!secret) return null;
    try {
        base32Decode(secret);      // 非法 Base32 直接丢弃
    } catch (e) {
        return null;
    }

    var period = normalizePeriod(raw.period);
    var digits = normalizeDigits(raw.digits);

    var rawLabelText = String(raw.label || '').trim();
    var label = rawLabelText || (raw.manual ? LABEL_MANUAL : LABEL_UNNAMED);
    var issuer = String(raw.issuer || '').trim();

    // 自定义名称优先取专用字段；旧文件只有展示名 name，
    // 与 label 相同或本身就是默认名的译文，都不应固化成自定义名称。
    var customName = String(raw.customName || '').trim();
    if (!customName) {
        var fallbackName = String(raw.name || '').trim();
        if (fallbackName && fallbackName !== label &&
            DEFAULT_NAME_TEXTS.indexOf(fallbackName) === -1) {
            customName = fallbackName;
        }
    }

    var account = {
        secret: secret,
        label: label,
        issuer: issuer,
        period: period,
        digits: digits,
        algorithm: normalizeAlgorithm(raw.algorithm)
    };
    if (customName) account.customName = customName;
    return account;
}

// 按 issuer|label|secret 去重：文件内部重复只留一条，并统计与本地重复的条数
function analyzeImport(list) {
    var exists = {};
    savedAccounts.forEach(function (a) {
        exists[accountKey(a)] = true;
    });

    var seen = {};
    var accounts = [];
    var dup = 0;
    var newCount = 0;
    var invalid = 0;

    list.forEach(function (item) {
        var account = normalizeImported(item);
        if (!account) {
            invalid++;
            return;
        }
        var key = accountKey(account);
        if (seen[key]) return;
        seen[key] = true;
        accounts.push(account);
        if (exists[key]) dup++;
        else newCount++;
    });

    return { accounts: accounts, dup: dup, newCount: newCount, invalid: invalid };
}

function currentImportMode() {
    var checked = document.querySelector('#importModes input:checked');
    return checked ? checked.value : 'merge';
}

function updateImportFooter() {
    if (!importState) return;
    var btn = el('importConfirm');
    var label = el('importConfirmLabel');

    if (currentImportMode() === 'replace') {
        var total = importState.accounts.length;
        btn.disabled = total === 0;
        label.textContent = total
            ? t('import.footerReplace', { n: total })
            : t('import.footerReplaceEmpty');
    } else {
        btn.disabled = importState.newCount === 0;
        label.textContent = importState.newCount
            ? t('import.footerImport', { n: importState.newCount })
            : t('import.footerNone');
    }
}

function setImportMode(mode) {
    Array.prototype.forEach.call(document.querySelectorAll('#importModes .import-mode'), function (wrap) {
        var radio = wrap.querySelector('input');
        radio.checked = radio.value === mode;
        wrap.classList.toggle('is-active', radio.checked);
    });
    updateImportFooter();
}

function showImportDialog(fileName, result) {
    importState = result;
    el('importFile').textContent = fileName;
    el('statFile').textContent = result.accounts.length;
    el('statNew').textContent = result.newCount;
    el('statDup').textContent = result.dup;
    // 全是重复条目时落到覆盖模式，否则合并按钮会无意义地禁用
    setImportMode(result.newCount ? 'merge' : 'replace');

    el('importModal').hidden = false;
    document.body.classList.add('modal-open');

    var note = el('importNote');
    if (result.invalid) {
        note.textContent = t('import.note', { n: result.invalid });
        note.hidden = false;
    } else {
        note.textContent = '';
        note.hidden = true;
    }

    var confirmBtn = el('importConfirm');
    if (confirmBtn.disabled) el('importCancel').focus();
    else confirmBtn.focus();
}

function closeImportDialog() {
    var modal = el('importModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('modal-open');
    importState = null;
    el('importFileInput').value = '';
    el('importBtn').focus();
}

// ============================================
// 删除单个账号（二次确认）
// ============================================
function openDeleteDialog(account, trigger) {
    if (!account) return;
    deleteState = { account: account, trigger: trigger || null };

    var name = displayName(account);
    var issuer = (account.issuer || '').trim();
    el('deleteDesc').textContent = issuer && issuer !== name ? name + ' · ' + issuer : name;

    el('deleteModal').hidden = false;
    document.body.classList.add('modal-open');
    // 默认焦点放在「取消」，误触回车不会直接删除
    el('deleteCancel').focus();
}

function closeDeleteDialog(restoreFocus) {
    var modal = el('deleteModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('modal-open');

    var state = deleteState;
    deleteState = null;
    if (restoreFocus !== false && state && state.trigger && document.contains(state.trigger)) {
        state.trigger.focus();
    }
}

function focusAfterDelete(index) {
    var rows = document.querySelectorAll('.saved-item');
    if (rows.length) {
        var row = rows[Math.min(index, rows.length - 1)];
        // 优先落到同一位置的「复制验证码」，键盘操作可以继续取码
        var target = row.querySelector('.saved-actions .icon-btn[data-act="copy"]') ||
            row.querySelector('.saved-actions .icon-btn');
        if (target) {
            target.focus();
            return;
        }
    }

    var importLink = document.querySelector('.empty-import');
    if (importLink) {
        importLink.focus();
        return;
    }
    var exportBtn = el('exportBtn');
    if (exportBtn) exportBtn.focus();
}

function deleteAccount() {
    if (!deleteState) return;
    var account = deleteState.account;
    var name = displayName(account);
    var index = savedAccounts.indexOf(account);
    if (index === -1) {
        closeDeleteDialog();
        return;
    }

    savedAccounts.splice(index, 1);
    if (editingIndex === index) editingIndex = -1;
    else if (editingIndex > index) editingIndex -= 1;

    persistSaved();
    renderSavedList();
    updateOwner();
    closeDeleteDialog(false);

    var shortName = name.length > 20 ? name.slice(0, 20) + '…' : name;
    showToast(t('toast.deleted', { name: shortName }));
    focusAfterDelete(index);
}

// ============================================
// 清空全部本地记录（二次确认）
// ============================================
function openClearDialog() {
    if (!savedAccounts.length) return;
    var total = savedAccounts.length;
    el('clearDesc').textContent = t('clear.desc', { n: total });
    el('clearConfirm').textContent = t('clear.confirm', { n: total });
    el('clearModal').hidden = false;
    document.body.classList.add('modal-open');
    // 默认焦点放在「取消」，误触回车不会直接删除
    el('clearCancel').focus();
}

function closeClearDialog(restoreFocus) {
    var modal = el('clearModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('modal-open');
    var back = el('clearBtn');
    if (restoreFocus !== false && back && !back.disabled) back.focus();
}

function clearAllAccounts() {
    savedAccounts = [];
    editingIndex = -1;
    persistSaved();
    renderSavedList();
    updateOwner();
    closeClearDialog(false);
    showToast(t('toast.cleared'));
    // 列表已空，焦点交给空状态里的导入入口，避免落在被禁用的按钮上
    var next = document.querySelector('.empty-import');
    if (next) next.focus();
}

function applyImport() {
    if (!importState) return;

    var mode = currentImportMode();
    var dup = importState.dup;
    var added = 0;

    if (mode === 'replace') {
        savedAccounts = importState.accounts.slice();
        added = savedAccounts.length;
    } else {
        importState.accounts.forEach(function (account) {
            var key = accountKey(account);
            if (savedAccounts.some(function (a) {
                return accountKey(a) === key;
            })) return;
            savedAccounts.push(account);
            added++;
        });
    }

    editingIndex = -1;
    persistSaved();
    renderSavedList();
    updateOwner();
    closeImportDialog();

    if (mode === 'replace') {
        showToast(t('toast.replaced', { n: added }), 'success');
    } else if (added) {
        showToast(dup
            ? t('toast.importedDup', { n: added, d: dup })
            : t('toast.imported', { n: added }), 'success');
    } else {
        showToast(t('toast.noNew'));
    }
}

function readImportFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
        showToast(t('toast.fileTooBig'), 'error');
        return;
    }

    var reader = new FileReader();
    reader.onload = function () {
        var data;
        try {
            data = JSON.parse(String(reader.result));
        } catch (e) {
            showToast(t('toast.badJson'), 'error');
            return;
        }

        var list = Array.isArray(data) ? data : (data && Array.isArray(data.accounts) ? data.accounts : null);
        if (!list) {
            showToast(t('toast.noAccounts'), 'error');
            return;
        }

        var result = analyzeImport(list);
        if (!result.accounts.length) {
            showToast(t('toast.noSecrets'), 'error');
            return;
        }
        showImportDialog(file.name || 'backup.json', result);
    };
    reader.onerror = function () {
        showToast(t('toast.readFail'), 'error');
    };
    reader.readAsText(file, 'utf-8');
}

function openExportMenu(focusFirst) {
    var btn = el('exportBtn');
    var menu = el('exportMenu');
    if (!btn || !menu) return;
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    if (focusFirst) {
        var first = menu.querySelector('.export-item');
        if (first) first.focus();
    }
}

function closeExportMenu() {
    var btn = el('exportBtn');
    var menu = el('exportMenu');
    if (!btn || !menu || menu.hidden) return;
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
}

// ============================================
// 事件绑定
// ============================================
el('secretInput').addEventListener('input', function () {
    applyInput();
});

// 粘贴进来的是完整密钥，标记后由 applyInput 立即写入
el('secretInput').addEventListener('paste', function () {
    justPasted = true;
    window.setTimeout(function () {
        justPasted = false;
    }, 0);
});

// 手动输入的密钥：Enter 视为输入完成，立即写入
el('secretInput').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || !current) return;
    e.preventDefault();
    commitSave(current);
});

// 离开输入框（点了别处、切到其他控件）也把当前密钥记下来；
// 太短的串多半是输入到一半，不落库
el('secretInput').addEventListener('blur', function () {
    if (!current || current.secret.length < 8) return;
    commitSave(current);
});

el('inputClear').addEventListener('click', function () {
    var input = el('secretInput');
    input.value = '';
    applyInput();
    input.focus();
});

el('clearBtn').addEventListener('click', function () {
    openClearDialog();
});

// 导出菜单
var exportBtnEl = el('exportBtn');
var exportMenuEl = el('exportMenu');

exportBtnEl.addEventListener('click', function (e) {
    e.stopPropagation();
    if (exportMenuEl.hidden) {
        openExportMenu(e.detail === 0);   // 键盘触发时才自动聚焦首项
    } else {
        closeExportMenu();
    }
});

exportMenuEl.addEventListener('click', function (e) {
    e.stopPropagation();
});

Array.prototype.forEach.call(exportMenuEl.querySelectorAll('.export-item'), function (item) {
    item.addEventListener('click', function () {
        var format = item.dataset.format;
        closeExportMenu();
        exportBtnEl.focus();

        if (!savedAccounts.length) {
            showToast(t('toast.noExport'), 'error');
            return;
        }
        if (format === 'json') exportJson();
        else if (format === 'csv') exportCsv();
        else if (format === 'otpauth') copyOtpauth();
    });
});

// 导入
el('importFileInput').addEventListener('change', function () {
    readImportFile(this.files && this.files[0]);
});

el('importModes').addEventListener('change', function (e) {
    if (e.target && e.target.name === 'importMode') setImportMode(e.target.value);
});

el('importConfirm').addEventListener('click', applyImport);
el('importCancel').addEventListener('click', closeImportDialog);
el('importClose').addEventListener('click', closeImportDialog);

el('importModal').addEventListener('click', function (e) {
    if (e.target === this) closeImportDialog();
});

// 清空确认
el('clearConfirm').addEventListener('click', clearAllAccounts);
el('clearCancel').addEventListener('click', closeClearDialog);
el('clearClose').addEventListener('click', closeClearDialog);
el('clearBackup').addEventListener('click', function () {
    exportJson();
});

el('clearModal').addEventListener('click', function (e) {
    if (e.target === this) closeClearDialog();
});

// 删除单个账号确认
el('deleteConfirm').addEventListener('click', deleteAccount);
el('deleteCancel').addEventListener('click', closeDeleteDialog);
el('deleteClose').addEventListener('click', closeDeleteDialog);
el('deleteBackup').addEventListener('click', function () {
    exportJson();
});

el('deleteModal').addEventListener('click', function (e) {
    if (e.target === this) closeDeleteDialog();
});

// 焦点限制在对话框内
function trapFocus(e, container) {
    if (e.key !== 'Tab') return;
    var focusable = Array.prototype.filter.call(
        container.querySelectorAll('button, input, [tabindex]:not([tabindex="-1"])'),
        function (node) {
            return !node.disabled && node.offsetParent !== null;
        }
    );
    if (!focusable.length) return;

    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
    }
}

el('importModal').addEventListener('keydown', function (e) {
    trapFocus(e, this);
});

el('clearModal').addEventListener('keydown', function (e) {
    trapFocus(e, this);
});

el('deleteModal').addEventListener('keydown', function (e) {
    trapFocus(e, this);
});

exportMenuEl.addEventListener('keydown', function (e) {
    var items = Array.prototype.slice.call(this.querySelectorAll('.export-item'));
    var idx = items.indexOf(document.activeElement);

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var next = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
        if (next < 0) next = items.length - 1;
        if (next >= items.length) next = 0;
        items[next].focus();
    } else if (e.key === 'Escape') {
        e.preventDefault();
        closeExportMenu();
        exportBtnEl.focus();
    } else if (e.key === 'Tab') {
        closeExportMenu();
    }
});

document.addEventListener('click', function () {
    closeExportMenu();
});

document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!el('deleteModal').hidden) {
        closeDeleteDialog();
        return;
    }
    if (!el('clearModal').hidden) {
        closeClearDialog();
        return;
    }
    if (!el('importModal').hidden) {
        closeImportDialog();
        return;
    }
    closeExportMenu();
});

// ============================================
// 工具与帮助页面共用侧栏，保留输入和倒计时状态。
function showPage() {
    if (qrDialog.open) qrDialog.close();
    var id = location.hash.slice(1);
    if (id !== 'intro' && id !== 'faq') id = 'tool';
    ['tool', 'intro', 'faq'].forEach(function (page) {
        el(page).hidden = page !== id;
    });
    el('docLinks').hidden = id === 'tool';
    document.querySelectorAll('.top-nav a').forEach(function (link) {
        if (link.hash === '#' + id) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
}
window.addEventListener('hashchange', showPage);
showPage();

// 搜索时展开命中的答案，清空后恢复搜索前的展开状态。
var faqSearch = el('faqSearch');
function filterFaq() {
    var words = faqSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    var anyMatch = false;
    document.querySelectorAll('.faq-group').forEach(function (group) {
        var category = group.querySelector('h3').textContent;
        var groupMatch = false;
        group.querySelectorAll('details').forEach(function (item) {
            var text = (category + ' ' + item.textContent).toLowerCase();
            item.hidden = !words.every(function (word) { return text.includes(word); });
            if (!item.hidden) groupMatch = true;
            if (words.length) {
                if (!item.hasAttribute('data-was-open')) item.dataset.wasOpen = String(item.open);
                item.open = !item.hidden;
            } else if (item.hasAttribute('data-was-open')) {
                item.open = item.dataset.wasOpen === 'true';
                delete item.dataset.wasOpen;
            }
        });
        group.hidden = !groupMatch;
        if (groupMatch) anyMatch = true;
    });
    el('faqEmpty').hidden = anyMatch;
}
faqSearch.addEventListener('input', filterFaq);
document.addEventListener('langchange', filterFaq);
el('faqReset').addEventListener('click', function () {
    faqSearch.value = '';
    filterFaq();
    faqSearch.focus();
});

function setQrMode(qr) {
    el('textField').hidden = qr;
    el('textMode').setAttribute('aria-pressed', String(!qr));
    el('qrMode').setAttribute('aria-pressed', String(qr));
    clearError();
}

el('textMode').onclick = function () {
    setQrMode(false);
    el('secretInput').focus();
};
el('qrMode').onclick = function () {
    setQrMode(true);
    el('uploadBtn').focus();
};
el('pasteBtn').onclick = async function () {
    var input = el('secretInput');
    input.focus();
    try {
        input.value = await navigator.clipboard.readText();
        applyInput({ immediate: true });
    } catch (e) {
        showToast(t('ui.pasteError'), 'error');
    }
};
el('importBtn').onclick = function () {
    el('importFileInput').value = '';
    el('importFileInput').click();
};

function closeAccountMenu(event) {
    var open = document.querySelector('.saved-actions details[open]');
    if (!open || (event.type === 'click' && open.contains(event.target))) return;
    open.open = false;
    if (event.key === 'Escape') open.querySelector('summary').focus();
}
document.addEventListener('click', closeAccountMenu);
document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') closeAccountMenu(event);
});

// ============================================
// 初始化
// ============================================
el('currentYear').textContent = new Date().getFullYear();

loadSettings();
loadSaved();
renderSavedList();
resetCodePanel();
// 对齐系统整秒；后台标签页恢复时立即重新读取时钟。
var refreshTimer;
function tick() {
    clearTimeout(refreshTimer);
    refresh();
    refreshTimer = setTimeout(tick, 1000 - Date.now() % 1000);
}
document.addEventListener('visibilitychange', function () {
    if (!document.hidden) tick();
});
window.addEventListener('pageshow', function (event) {
    if (event.persisted) tick();
});
tick();

// 切换语言后，脚本渲染出来的内容需要按新语言重绘；
// HTML 里带 data-i18n 的静态文案由 i18n.js 自己处理。
document.addEventListener('langchange', function () {
    // 正在重命名时保留输入框，避免刚输入的名称被重绘丢掉
    if (editingIndex === -1) renderSavedList();
    updateOwner();
    if (!current) resetCodePanel();
    updateRowTimers(Date.now());

    var copyLabelNode = el('copyLabel');
    if (copyLabelNode) copyLabelNode.textContent = t('copy.label');

    if (current) el('codeMeta').textContent = t('code.meta', { n: normalizePeriod(current.period) });

    var importModal = el('importModal');
    if (importState && importModal && !importModal.hidden) updateImportFooter();

    var clearModal = el('clearModal');
    if (clearModal && !clearModal.hidden && savedAccounts.length) {
        el('clearDesc').textContent = t('clear.desc', { n: savedAccounts.length });
        el('clearConfirm').textContent = t('clear.confirm', { n: savedAccounts.length });
    }

    var deleteModal = el('deleteModal');
    if (deleteState && deleteModal && !deleteModal.hidden) {
        var deleting = displayName(deleteState.account);
        var deletingIssuer = (deleteState.account.issuer || '').trim();
        el('deleteDesc').textContent =
            deletingIssuer && deletingIssuer !== deleting ? deleting + ' · ' + deletingIssuer : deleting;
    }
});
// ============================================
// 返回顶部
// ============================================
(function () {
    var btn = document.getElementById('toTop');
    if (!btn) return;

    var ticking = false;

    function sync() {
        ticking = false;
        btn.classList.toggle('is-on', window.scrollY > 360);
    }

    window.addEventListener('scroll', function () {
        if (ticking) return;
        ticking = true;
        window.requestAnimationFrame(sync);
    }, { passive: true });

    btn.addEventListener('click', function () {
        var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, left: 0, behavior: reduce ? 'auto' : 'smooth' });

        // 把焦点交还页面标题，键盘与读屏用户能知道已经回到顶部
        var title = document.querySelector('#tool:not([hidden]) h1, .doc:not([hidden]) h2');
        if (title) {
            title.tabIndex = -1;
            title.focus({ preventScroll: true });
        }
        sync();
    });

    sync();
})();
