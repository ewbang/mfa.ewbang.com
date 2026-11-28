/* ============================================================
   ewbang · 多因素身份验证 MFA —— 交互逻辑
   ============================================================ */

// ============================================
// 常量与状态
// ============================================
var STORAGE_KEY = 'mfaTotpAccounts';
var current = null;           // 当前解析出的认证信息
var savedAccounts = [];       // 本地记住的账号
var lastCode = '';            // 上一次渲染的验证码，避免无谓重绘
var copyTimer = null;
var editingIndex = -1;        // 正在重命名的账号下标
var justPasted = false;       // 刚刚粘贴过：粘贴内容是完整的，可立即保存

var DEFAULT_PARAMS = { period: 30, digits: 6, algorithm: 'SHA-1' };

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
    var clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
    if (!clean) throw new Error('密钥不能为空');

    var bits = '';
    for (var i = 0; i < clean.length; i++) {
        var idx = B32_ALPHABET.indexOf(clean[i]);
        if (idx === -1) throw new Error('密钥包含非法字符');
        bits += idx.toString(2).padStart(5, '0');
    }
    var byteLen = Math.floor(bits.length / 8);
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
    if (!m) throw new Error('otpauth 链接格式不正确');

    var type = m[1].toLowerCase();
    if (type !== 'totp') throw new Error('仅支持 TOTP 类型的链接');

    var label = decodeURIComponent(m[2] || '');
    var query = {};
    m[3].split('&').forEach(function (kv) {
        if (!kv) return;
        var pair = kv.split('=');
        query[decodeURIComponent(pair[0]).toLowerCase()] = decodeURIComponent(pair[1] || '');
    });

    if (!query.secret) throw new Error('链接中缺少 secret 密钥');

    var issuer = query.issuer || '';
    // label 形如 "Issuer:Account"
    if (label.indexOf(':') > -1) {
        var parts = label.split(':');
        if (!issuer) issuer = parts[0];
        label = parts[1];
    }

    return {
        secret: query.secret,
        label: (label || '').trim() || '未命名账号',
        issuer: issuer.trim(),
        period: parseInt(query.period, 10) || DEFAULT_PARAMS.period,
        digits: parseInt(query.digits, 10) || DEFAULT_PARAMS.digits,
        algorithm: normalizeAlgorithm(query.algorithm)
    };
}

function normalizeAlgorithm(name) {
    var map = {
        'SHA1': 'SHA-1', 'SHA-1': 'SHA-1',
        'SHA256': 'SHA-256', 'SHA-256': 'SHA-256',
        'SHA512': 'SHA-512', 'SHA-512': 'SHA-512'
    };
    return map[(name || 'SHA1').toUpperCase()] || 'SHA-1';
}

function parseInput(raw) {
    var text = (raw || '').trim();
    if (!text) throw new Error('请输入密钥或 otpauth 链接');

    if (/^otpauth:\/\//i.test(text)) {
        return parseOtpauth(text);
    }
    // 纯密钥
    base32Decode(text); // 校验合法性
    return {
        secret: text.replace(/\s+/g, ''),
        label: '手动输入的密钥',
        issuer: '',
        period: DEFAULT_PARAMS.period,
        digits: DEFAULT_PARAMS.digits,
        algorithm: DEFAULT_PARAMS.algorithm
    };
}

// ============================================
// TOTP 计算（RFC 6238，Web Crypto HMAC）
// ============================================
function totp(account, timestamp) {
    var counter = Math.floor(timestamp / 1000 / account.period);
    var timeBuf = new ArrayBuffer(8);
    var view = new DataView(timeBuf);
    view.setUint32(0, Math.floor(counter / 0x100000000));
    view.setUint32(4, counter >>> 0);

    return crypto.subtle.importKey(
        'raw',
        base32Decode(account.secret),
        { name: 'HMAC', hash: account.algorithm },
        false,
        ['sign']
    ).then(function (key) {
        return crypto.subtle.sign('HMAC', key, timeBuf);
    }).then(function (hmac) {
        var bytes = new Uint8Array(hmac);
        var offset = bytes[bytes.length - 1] & 0x0f;
        var binary = ((bytes[offset] & 0x7f) << 24) |
            (bytes[offset + 1] << 16) |
            (bytes[offset + 2] << 8) |
            bytes[offset + 3];
        var otp = binary % Math.pow(10, account.digits);
        return String(otp).padStart(account.digits, '0');
    });
}

function formatCode(code) {
    if (!code) return '------';
    var half = Math.ceil(code.length / 2);
    return code.slice(0, half) + ' ' + code.slice(half);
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
        // 只保留结构完整的记录，一条脏数据不该让整张列表失效
        savedAccounts = data.filter(function (item) {
            return item && typeof item === 'object' && typeof item.secret === 'string' && item.secret;
        });
    } catch (e) {
        savedAccounts = [];
        // 读取失败时先把原始内容备份，避免之后任意一次写入把历史密钥整体覆盖
        try {
            localStorage.setItem(STORAGE_KEY + '__backup', raw);
        } catch (err) { }
        window.setTimeout(function () {
            showToast('本地密钥读取失败，原始数据已备份为 ' + STORAGE_KEY + '__backup', 'error', 7000);
        }, 0);
    }
}

function persistSaved() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(savedAccounts));
    } catch (e) {
        showToast('本地保存失败：' + e.message, 'error');
    }
}

function accountKey(a) {
    return (a.issuer || '') + '|' + a.label + '|' + a.secret;
}

function addToSaved(account) {
    if (!el('saveHistory').checked) return;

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
        return;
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
}

// ============================================
// 渲染：验证码数字
// ============================================
var rowRingCircumference = 2 * Math.PI * 4.6;   // 行内倒计时小圆环
var ringCircumference = 2 * Math.PI * 18;       // 主面板倒计时圆环（r=18）

function renderDigits(code) {
    var box = el('codeValue');
    var total = code ? code.length : (current ? current.digits : DEFAULT_PARAMS.digits);
    var half = Math.ceil(total / 2);
    var chars = code ? code.split('') : new Array(total).fill('–');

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
            cell.style.animationDelay = ((i - from) * 36 + g * 20) + 'ms';
            group.appendChild(cell);
        }
        box.appendChild(group);
    }
}

function renderParsed(account) {
    var box = el('parsedBox');
    var tags = el('paramTags');
    if (!box || !tags) return;
    var acc = account || DEFAULT_PARAMS;
    box.classList.remove('hidden');
    tags.innerHTML = '';
    [
        acc.algorithm || DEFAULT_PARAMS.algorithm,
        (acc.digits || DEFAULT_PARAMS.digits) + ' 位',
        (acc.period || DEFAULT_PARAMS.period) + ' 秒',
        'TOTP'
    ].forEach(function (text) {
        var span = document.createElement('span');
        span.className = 'param-tag';
        span.textContent = text;
        tags.appendChild(span);
    });
}

// 账号显示名：优先用户自定义名称
function displayName(account) {
    var custom = (account.customName || '').trim();
    if (custom) return custom;
    return (account.label || '').trim() || '未命名账号';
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
    for (var i = 0; i < savedAccounts.length; i++) {
        var item = savedAccounts[i];
        if (accountKey(item) === key) return item;
        // 只粘贴了纯密钥时没有 label / issuer，退化为按密钥匹配，便于显示账号名
        if (!bySecret && item.secret === account.secret) bySecret = item;
    }
    return bySecret;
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
        exportBtn.title = savedAccounts.length ? '导入 / 导出密钥' : '暂无密钥，可导入 JSON 备份';
    }
    // 没有记录时只锁住导出项，导入入口必须保持可用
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
            '<strong>还没有记住的账号</strong>' +
            '<span>成功解析密钥后会自动出现在这里<br>点铅笔图标即可重命名</span>';

        var importLink = document.createElement('button');
        importLink.className = 'empty-import';
        importLink.type = 'button';
        importLink.textContent = '从 JSON 备份导入';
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
            nameInput.setAttribute('aria-label', '重命名该账号');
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
            tip.textContent = 'Enter 保存 · Esc 取消';
            meta.appendChild(tip);
        } else {
            var name = document.createElement('div');
            name.className = 'saved-name';
            name.textContent = label;
            name.title = label;
            var issuer = document.createElement('div');
            issuer.className = 'saved-issuer';
            issuer.textContent = account.issuer || '本地账号';
            meta.appendChild(name);
            meta.appendChild(issuer);
        }

        var code = document.createElement('div');
        code.className = 'saved-code';
        code.id = 'saved-code-' + index;
        code.textContent = '------';

        var codeCell = document.createElement('div');
        codeCell.className = 'saved-code-cell';
        codeCell.appendChild(code);
        codeCell.appendChild(buildRowTimer(account, index));

        var actions = document.createElement('div');
        actions.className = 'saved-actions';

        if (editing) {
            actions.appendChild(iconButton('confirm', ICON_CHECK, '保存名称', function () {
                commitRename(index);
            }));
            actions.appendChild(iconButton('cancel', ICON_X, '取消重命名', function () {
                cancelRename();
            }));
        } else {
            actions.appendChild(iconButton('', ICON_PENCIL, '重命名', function () {
                startRename(index);
            }));
            var rowCopyBtn = iconButton('', ICON_COPY, '复制验证码', function () {
                copySavedCode(rowCopyBtn, code.textContent);
            });
            actions.appendChild(rowCopyBtn);
            actions.appendChild(iconButton('danger', ICON_TRASH, '删除该账号', function () {
                savedAccounts.splice(index, 1);
                if (editingIndex === index) editingIndex = -1;
                else if (editingIndex > index) editingIndex -= 1;
                persistSaved();
                renderSavedList();
                updateOwner();
                showToast('已删除该账号');
            }));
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
        showToast('名称不能为空，已保留原名称', 'warn');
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
    showToast('已重命名为「' + value + '」');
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
    renderParsed(account);

    // 只有“一次到位”的内容才自动入库：
    // 粘贴、二维码、otpauth 链接，或调用方显式要求。
    // 手动逐字输入不按时间自动保存——否则中途停顿会把 "MFRG…" 这类半截密钥记成账号。
    var viaLink = /^otpauth:\/\//i.test(raw.trim());
    if (viaLink || (options && options.immediate) || justPasted) {
        addToSaved(account);
    }

    updateOwner();
    // 重命名进行中不重建列表，避免输入被打断
    if (editingIndex === -1) renderSavedList();
    refresh();
}

// 手动输入的密钥：Enter / 失焦时视为输入完成，再写入本地历史
function commitSave(account) {
    if (!account) return;
    addToSaved(account);
    if (editingIndex === -1) renderSavedList();
}

function resetCodePanel() {
    el('codePanel').classList.add('empty');
    el('copyBtn').disabled = true;
    renderParsed(DEFAULT_PARAMS);
    el('codeNote').textContent = '输入密钥后自动生成';
    el('codeProgress').style.width = '0%';
    el('ringText').textContent = '--';
    var fill = el('ringFill');
    if (fill) fill.style.strokeDashoffset = ringCircumference.toFixed(2);
    el('codeValue').classList.add('placeholder');
    el('codeOwner').hidden = true;
    el('codeOwner').textContent = '';
    renderDigits(null);
}

// ============================================
// 定时刷新验证码 + 倒计时
// ============================================
// 行内倒计时：按该账号自己的周期计算，周期不同的账号也不会互相干扰
function buildRowTimer(account, index) {
    var period = account.period || DEFAULT_PARAMS.period;
    var box = document.createElement('span');
    box.className = 'saved-timer';
    box.id = 'row-timer-' + index;
    box.title = '每 ' + period + ' 秒刷新';
    box.innerHTML =
        '<svg viewBox="0 0 12 12" aria-hidden="true">' +
        '<circle class="st-track" cx="6" cy="6" r="4.6"/>' +
        '<circle class="st-fill" id="row-ring-' + index + '" cx="6" cy="6" r="4.6" ' +
        'stroke-dasharray="' + rowRingCircumference.toFixed(2) + '"/>' +
        '</svg>' +
        '<b class="st-num">' + period + '</b>' +
        '<i class="st-unit">s</i>';
    return box;
}

function updateRowTimers(now) {
    var secs = Math.floor(now / 1000);
    savedAccounts.forEach(function (acc, index) {
        var box = el('row-timer-' + index);
        if (!box) return;

        var period = acc.period || DEFAULT_PARAMS.period;
        var remaining = period - (secs % period);

        var num = box.querySelector('.st-num');
        if (num && num.textContent !== String(remaining)) {
            num.textContent = String(remaining);
        }

        var ring = el('row-ring-' + index);
        if (ring) {
            ring.style.strokeDashoffset =
                rowRingCircumference * (1 - remaining / period);
        }

        box.classList.toggle('is-soon', remaining <= 5);
        box.title = remaining + ' 秒后刷新';
    });
}

function refresh() {
    var now = Date.now();
    var period = current ? current.period : DEFAULT_PARAMS.period;
    var elapsed = Math.floor(now / 1000) % period;
    var remaining = period - elapsed;

    // 倒计时（仅在已解析密钥时启用以避免误导）
    if (current) {
        el('ringText').textContent = remaining;
        el('codeProgress').style.width = (remaining / period * 100).toFixed(2) + '%';
        var fill = el('ringFill');
        if (fill) {
            fill.style.strokeDashoffset =
                (ringCircumference * (1 - remaining / period)).toFixed(2);
        }
        el('codeMeta').textContent = '每 ' + period + ' 秒刷新';
        // 最后 5 秒转为警示色，提醒尽快填写
        el('codePanel').classList.toggle('is-soon', remaining <= 5);
    } else {
        el('ringText').textContent = '--';
        var emptyRing = el('ringFill');
        if (emptyRing) emptyRing.style.strokeDashoffset = ringCircumference.toFixed(2);
        el('codePanel').classList.remove('is-soon');
    }

    updateRowTimers(now);

    // 已保存账号：无论是否输入密钥都持续刷新
    savedAccounts.forEach(function (acc, index) {
        totp(acc, now).then(function (code) {
            var node = el('saved-code-' + index);
            if (!node) return;
            var text = formatCode(code);
            if (node.textContent === text) return;
            node.textContent = text;
            if (!code) return;
            // 刷新瞬间轻微提示，避免盯着看才发现换码
            node.classList.remove('is-fresh');
            void node.offsetWidth;
            node.classList.add('is-fresh');
        }).catch(function () { });
    });

    // 当前验证码
    if (current) {
        var account = current;
        totp(account, now).then(function (code) {
            if (account !== current) return;
            if (code !== lastCode) {
                lastCode = code;
                renderDigits(code);
                el('codePanel').classList.remove('empty');
                el('codeNote').textContent = '仅在本机计算，用完即弃';
            }
            var btn = el('copyBtn');
            btn.disabled = false;
            btn.dataset.code = code;
        }).catch(function (e) {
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
    label.textContent = '已复制';
    clearTimeout(copyTimer);
    copyTimer = setTimeout(function () {
        btn.classList.remove('copied');
        label.textContent = '复制验证码';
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
            else showToast('复制失败，请手动复制', 'error');
        });
    } else if (legacyCopy(text)) {
        onDone();
    } else {
        showToast('复制失败，请手动复制', 'error');
    }
}

// 主面板「复制验证码」：只有它自己会变成「已复制」
function copyText(text) {
    writeClipboard(text, function () {
        showToast('验证码已复制', 'success');
        flashCopied();
    });
}

// 已保存账号行内的复制按钮：反馈只作用在被点的图标上
function copySavedCode(btn, raw) {
    var text = (raw || '').replace(/\s/g, '');
    if (!text || text.indexOf('-') !== -1) {
        showToast('验证码尚未生成，请稍候', 'error');
        return;
    }
    writeClipboard(text, function () {
        showToast('验证码已复制', 'success');
        flashIconDone(btn);
    });
}

el('copyBtn').addEventListener('click', function () {
    copyText(this.dataset.code || '');
});

// ============================================
// 二维码图片识别（上传 / 粘贴）
// ============================================
function decodeImageFile(file) {
    if (!file) return;
    if (typeof jsQR === 'undefined') {
        showToast('二维码解码库未加载，请检查网络', 'error');
        return;
    }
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
            var result = jsQR(data.data, data.width, data.height);
            if (result && result.data) {
                el('secretInput').value = result.data;
                applyInput({ immediate: true });
                showToast('二维码解析成功', 'success');
            } else {
                showError('未能识别图片中的二维码，请换一张清晰截图');
            }
        };
        img.onerror = function () {
            showError('图片读取失败，请换一张图片');
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

el('uploadBtn').addEventListener('click', function () {
    el('fileInput').click();
});

el('fileInput').addEventListener('change', function () {
    if (this.files && this.files[0]) decodeImageFile(this.files[0]);
    this.value = '';
});

window.addEventListener('paste', function (e) {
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
    var label = account.label || 'account';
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
        showToast('导出失败：' + e.message, 'error');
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
                issuer: a.issuer || '',
                label: a.label || '',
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
    if (ok) showToast('已导出 ' + savedAccounts.length + ' 条密钥（JSON）', 'success');
}

function csvCell(value) {
    var s = (value === null || value === undefined) ? '' : String(value);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportCsv() {
    var rows = [['名称', '来源', '账号标识', '密钥', '算法', '位数', '周期(秒)', 'otpauth 链接']];
    savedAccounts.forEach(function (a) {
        rows.push([
            displayName(a),
            a.issuer || '',
            a.label || '',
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
    if (ok) showToast('已导出 ' + savedAccounts.length + ' 条密钥（CSV）', 'success');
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
    copyPlain(text, '已复制 ' + savedAccounts.length + ' 条 otpauth 链接');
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

    var secret = String(raw.secret || '').replace(/\s+/g, '').toUpperCase();
    if (!secret) return null;
    try {
        base32Decode(secret);      // 非法 Base32 直接丢弃
    } catch (e) {
        return null;
    }

    var period = parseInt(raw.period, 10);
    if (!period || period < 1 || period > 600) period = DEFAULT_PARAMS.period;
    var digits = parseInt(raw.digits, 10);
    if (digits !== 6 && digits !== 8) digits = DEFAULT_PARAMS.digits;

    var label = String(raw.label || '').trim() || '未命名账号';
    var issuer = String(raw.issuer || '').trim();

    // 本页导出的 name 是展示名，与 label 不同则视为自定义名称
    var customName = String(raw.customName || raw.name || '').trim();
    if (customName === label) customName = '';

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
        label.textContent = total ? '覆盖为 ' + total + ' 条' : '没有可导入的条目';
    } else {
        btn.disabled = importState.newCount === 0;
        label.textContent = importState.newCount
            ? '导入 ' + importState.newCount + ' 条'
            : '没有新条目';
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
        note.textContent = '另有 ' + result.invalid + ' 条记录因密钥非法或字段缺失被忽略。';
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
    el('exportBtn').focus();
}

// ============================================
// 清空全部本地记录（二次确认）
// ============================================
function openClearDialog() {
    if (!savedAccounts.length) return;
    var total = savedAccounts.length;
    el('clearDesc').textContent = '本机保存的 ' + total + ' 条密钥将被移除';
    el('clearConfirm').textContent = '清空 ' + total + ' 条';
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
    showToast('已清空全部本地账号');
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
        showToast('已覆盖为 ' + added + ' 条密钥', 'success');
    } else if (added) {
        showToast('已导入 ' + added + ' 条密钥' + (dup ? '，跳过 ' + dup + ' 条重复' : ''), 'success');
    } else {
        showToast('没有需要导入的新条目');
    }
}

function readImportFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
        showToast('文件超过 2MB，请确认选择的是 JSON 备份', 'error');
        return;
    }

    var reader = new FileReader();
    reader.onload = function () {
        var data;
        try {
            data = JSON.parse(String(reader.result));
        } catch (e) {
            showToast('不是有效的 JSON 文件', 'error');
            return;
        }

        var list = Array.isArray(data) ? data : (data && Array.isArray(data.accounts) ? data.accounts : null);
        if (!list) {
            showToast('文件里没有找到 accounts 数组', 'error');
            return;
        }

        var result = analyzeImport(list);
        if (!result.accounts.length) {
            showToast('文件里没有可识别的密钥记录', 'error');
            return;
        }
        showImportDialog(file.name || 'backup.json', result);
    };
    reader.onerror = function () {
        showToast('读取文件失败，请重试', 'error');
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
    this.hidden = true;
    clearError();
    current = null;
    lastCode = '';
    resetCodePanel();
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
        var action = item.dataset.action;
        closeExportMenu();
        exportBtnEl.focus();

        if (action === 'import') {
            el('importFileInput').value = '';
            el('importFileInput').click();
            return;
        }

        if (!savedAccounts.length) {
            showToast('还没有可导出的密钥', 'error');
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
// 顶部快捷锚点：滚动时高亮当前区块
// ============================================
(function () {
    var links = document.querySelectorAll('.top-nav a[href^="#"]');
    if (!links.length || !('IntersectionObserver' in window)) return;

    var linkMap = {};
    Array.prototype.forEach.call(links, function (link) {
        var id = link.getAttribute('href').slice(1);
        var target = document.getElementById(id);
        if (target) linkMap[id] = link;
    });

    function setActive(id) {
        Array.prototype.forEach.call(links, function (link) {
            var on = link.getAttribute('href') === '#' + id;
            link.classList.toggle('is-active', on);
            if (on) {
                link.setAttribute('aria-current', 'true');
            } else {
                link.removeAttribute('aria-current');
            }
        });
    }

    var observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            if (!linkMap[entry.target.id]) return;
            setActive(entry.target.id);
        });
    }, { rootMargin: '-18% 0px -62% 0px', threshold: 0 });

    Object.keys(linkMap).forEach(function (id) {
        observer.observe(document.getElementById(id));
    });
})();

// ============================================
// 初始化
// ============================================
el('currentYear').textContent = new Date().getFullYear();

loadSaved();
renderSavedList();
renderDigits(null);
renderParsed(DEFAULT_PARAMS);
setInterval(refresh, 1000);
refresh();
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
        var title = document.querySelector('.hero .title');
        if (title) title.focus({ preventScroll: true });
        sync();
    });

    sync();
})();
