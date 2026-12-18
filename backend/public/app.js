const ICONS = window.DECK_ICONS || {};

let config = { cols: 5, rows: 3, buttons: {} };
let liveState = {
    discordConnected: false,
    discordMute: false,
    discordDeaf: false,
    obsConnected: false,
    obsRecording: false
};
let editMode = false;
let editingIndex = null;
let ws = null;
let activeHoldCleanup = null;

const deckGrid = document.getElementById('deckGrid');
const toggleEditBtn = document.getElementById('toggleEditBtn');
const gridControls = document.getElementById('gridControls');
const colsSelect = document.getElementById('colsSelect');
const rowsSelect = document.getElementById('rowsSelect');
const statusDot = document.getElementById('statusDot');
const discordBadge = document.getElementById('discordBadge');
const iconPicker = document.getElementById('iconPicker');

const editModal = document.getElementById('editModal');
const modalSlotLabel = document.getElementById('modalSlotLabel');
const btnLabel = document.getElementById('btnLabel');
const btnIconInput = document.getElementById('btnIcon');
const btnColor = document.getElementById('btnColor');
const btnAction = document.getElementById('btnAction');
const btnPayload = document.getElementById('btnPayload');
const payloadField = document.getElementById('payloadField');
const actionHint = document.getElementById('actionHint');

const ACTION_META = {
    DISCORD_MUTE: {
        needsPayload: false,
        placeholder: 'Não precisa preencher',
        hint: 'Integração direta via Discord RPC. Alterna o microfone e muda a cor do botão automaticamente.'
    },
    DISCORD_DEAF: {
        needsPayload: false,
        placeholder: 'Não precisa preencher',
        hint: 'Integração direta via Discord RPC. Silencia/ativa o áudio de saída do Discord.'
    },
    MEDIA: {
        needsPayload: true,
        placeholder: 'AudioPlay',
        hint: 'Opções: AudioPlay, AudioPause, AudioNext, AudioPrev, AudioVolUp, AudioVolDown, AudioMute'
    },
    OBS_SCENE: {
        needsPayload: true,
        placeholder: 'Nome exato da Cena',
        hint: 'Digite o nome exato da cena criada no OBS Studio.'
    },
    OBS_RECORD: {
        needsPayload: false,
        placeholder: 'Não precisa preencher',
        hint: 'Inicia ou para a gravação no OBS Studio conectado via WebSocket.'
    },
    SHORTCUT: {
        needsPayload: true,
        placeholder: 'F13',
        hint: 'Use F13..F20 (sem conflito) ou combinações como LeftControl+LeftAlt+M, LeftSuper+LeftShift+S'
    },
    OPEN_APP: {
        needsPayload: true,
        placeholder: 'spotify:',
        hint: 'Exemplos: spotify:, discord://, wt.exe, calc.exe ou URL https://...'
    },
    TEXT: {
        needsPayload: true,
        placeholder: 'Texto para digitar',
        hint: 'Digita automaticamente o texto informado onde o cursor estiver.'
    }
};

function updateActionFormUI() {
    const meta = ACTION_META[btnAction.value] || ACTION_META.SHORTCUT;
    btnPayload.placeholder = meta.placeholder;
    btnPayload.disabled = !meta.needsPayload;
    payloadField.style.opacity = meta.needsPayload ? '1' : '0.45';
    if (!meta.needsPayload) btnPayload.value = '';
    actionHint.textContent = meta.hint;
}

btnAction.onchange = updateActionFormUI;

function renderIconHTML(iconValue) {
    if (ICONS[iconValue]) return `<div class="key-icon-wrap">${ICONS[iconValue]}</div>`;
    return `<div class="key-icon-wrap"><span class="key-emoji">${iconValue || '•'}</span></div>`;
}

function hexToRgba(hex, alpha) {
    const clean = (hex || '#6366f1').replace('#', '');
    const r = parseInt(clean.substring(0, 2), 16) || 99;
    const g = parseInt(clean.substring(2, 4), 16) || 102;
    const b = parseInt(clean.substring(4, 6), 16) || 241;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}


function connectWS() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${location.host}`);

    ws.onopen = () => statusDot.classList.add('online');
    ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'CONFIG_UPDATED') {
            config = msg.config;
            renderGrid();
        } else if (msg.type === 'STATE_UPDATE') {
            liveState = msg.state;
            updateHeaderStatus();
            renderGrid();
        }
    };
    ws.onclose = () => {
        statusDot.classList.remove('online');
        setTimeout(connectWS, 2000);
    };
}

async function fetchConfig() {
    const res = await fetch('/api/config');
    config = await res.json();
    colsSelect.value = config.cols;
    rowsSelect.value = config.rows;
    renderGrid();
}

async function saveConfig() {
    await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
    });
}

function resolveVisualState(btnData) {
    let color = btnData.color || '#6366f1';
    let icon = btnData.icon;
    let label = btnData.label || '';

    if (btnData.action === 'DISCORD_MUTE') {
        if (liveState.discordMute) {
            color = '#ef4444';
            icon = 'mic-off';
        } else {
            color = '#10b981';
            icon = 'mic';
        }
    } else if (btnData.action === 'DISCORD_DEAF') {
        if (liveState.discordDeaf) {
            color = '#ef4444';
            icon = 'volume-x';
        } else {
            color = '#3b82f6';
            icon = 'headphones';
        }
    }

    return { color, icon, label };
}

function sendExecute(btnData, hapticMs = 20) {
    if (hapticMs && navigator.vibrate) navigator.vibrate(hapticMs);
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
            type: 'EXECUTE',
            action: btnData.action,
            payload: btnData.payload
        }));
    }
}

function isHoldRepeatable(btnData) {
    return btnData?.action === 'MEDIA' && (btnData.payload === 'AudioVolUp' || btnData.payload === 'AudioVolDown');
}

function stopActiveHold() {
    if (activeHoldCleanup) {
        activeHoldCleanup();
        activeHoldCleanup = null;
    }
}

window.addEventListener('blur', stopActiveHold);

function getEffectiveGridDimensions() {
    let cols = config.cols;
    let rows = config.rows;

    const isPortraitPhone = window.innerWidth <= 600 && window.innerHeight > window.innerWidth;
    if (isPortraitPhone && cols > rows) {
        [cols, rows] = [rows, cols];
    }

    const availableWidth = deckGrid.clientWidth || window.innerWidth - 32;
    const minColWidth = window.innerWidth <= 768 ? 78 : 96;
    const maxColsThatFit = Math.max(2, Math.floor(availableWidth / minColWidth));
    cols = Math.min(cols, maxColsThatFit);

    return { cols, rows };
}

function updateKeySizing() {
    const sampleKey = deckGrid.querySelector('.deck-key, .deck-key-empty');
    if (!sampleKey) return;
    const rect = sampleKey.getBoundingClientRect();
    const minSide = Math.min(rect.width, rect.height);
    if (minSide <= 0) return;

    const iconSize = Math.round(Math.max(20, Math.min(44, minSide * 0.34)));
    const fontSize = Math.round(Math.max(10, Math.min(14, minSide * 0.135)));
    deckGrid.style.setProperty('--key-icon-size', `${iconSize}px`);
    deckGrid.style.setProperty('--key-font-size', `${fontSize}px`);
}

let resizeRaf = null;
window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => renderGrid());
});

function renderGrid() {
    stopActiveHold();
    const { cols } = getEffectiveGridDimensions();
    deckGrid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    deckGrid.style.gridTemplateRows = '';
    deckGrid.innerHTML = '';

    const totalSlots = config.cols * config.rows;

    for (let i = 0; i < totalSlots; i++) {
        const btnData = config.buttons[String(i)];
        const keyEl = document.createElement('button');
        keyEl.type = 'button';

        if (btnData) {
            const visual = resolveVisualState(btnData);
            keyEl.className = 'deck-key';
            keyEl.style.setProperty('--glow-center', hexToRgba(visual.color, 0.55));
            keyEl.style.setProperty('--glow-outer', hexToRgba(visual.color, 0.25));
            keyEl.style.borderColor = hexToRgba(visual.color, 0.5);

            keyEl.innerHTML = `
        ${renderIconHTML(visual.icon)}
        <span class="key-label">${visual.label}</span>
        ${editMode ? '<span class="edit-badge">Editar</span>' : ''}
      `;
        } else {
            keyEl.className = 'deck-key-empty';
            keyEl.textContent = editMode ? '+' : '';
        }

        if (editMode) {
            keyEl.onclick = () => openModal(i);
        } else if (btnData) {
            keyEl.addEventListener('contextmenu', (e) => e.preventDefault());
            keyEl.addEventListener('pointerdown', (e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                e.preventDefault();
                stopActiveHold();

                keyEl.classList.add('pressed');
                sendExecute(btnData, 20);

                let holdTimer = null;
                let repeatInterval = null;

                if (isHoldRepeatable(btnData)) {
                    holdTimer = setTimeout(() => {
                        keyEl.classList.add('holding');
                        sendExecute(btnData, 8);
                        repeatInterval = setInterval(() => sendExecute(btnData, 8), 95);
                    }, 280);
                }

                const cleanup = () => {
                    clearTimeout(holdTimer);
                    clearInterval(repeatInterval);
                    keyEl.classList.remove('pressed', 'holding');
                    keyEl.removeEventListener('pointerup', cleanup);
                    keyEl.removeEventListener('pointercancel', cleanup);
                    keyEl.removeEventListener('pointerleave', cleanup);
                    if (activeHoldCleanup === cleanup) activeHoldCleanup = null;
                };

                activeHoldCleanup = cleanup;
                keyEl.addEventListener('pointerup', cleanup);
                keyEl.addEventListener('pointercancel', cleanup);
                keyEl.addEventListener('pointerleave', cleanup);
            });
        }

        deckGrid.appendChild(keyEl);
    }

    requestAnimationFrame(updateKeySizing);
}

Object.keys(ICONS).forEach((name) => {
    const opt = document.createElement('button');
    opt.type = 'button';
    opt.className = 'icon-option';
    opt.innerHTML = ICONS[name];
    opt.title = name;
    opt.onclick = () => {
        btnIconInput.value = name;
        document.querySelectorAll('.icon-option').forEach((el) => el.classList.remove('selected'));
        opt.classList.add('selected');
    };
    iconPicker.appendChild(opt);
});

toggleEditBtn.onclick = () => {
    editMode = !editMode;
    toggleEditBtn.textContent = editMode ? 'Concluir' : 'Configurar';
    toggleEditBtn.classList.toggle('active', editMode);
    gridControls.classList.toggle('visible', editMode);
    renderGrid();
};

colsSelect.onchange = () => {
    config.cols = Number(colsSelect.value);
    saveConfig();
    renderGrid();
};

rowsSelect.onchange = () => {
    config.rows = Number(rowsSelect.value);
    saveConfig();
    renderGrid();
};

function openModal(index) {
    editingIndex = String(index);
    modalSlotLabel.textContent = index + 1;
    const existing = config.buttons[editingIndex] || {};
    btnLabel.value = existing.label || '';
    btnIconInput.value = existing.icon || 'mic';
    btnColor.value = existing.color || '#6366f1';
    btnAction.value = existing.action || 'DISCORD_MUTE';
    btnPayload.value = existing.payload || '';

    document.querySelectorAll('.icon-option').forEach((el) => {
        el.classList.toggle('selected', el.title === btnIconInput.value);
    });

    updateActionFormUI();
    editModal.classList.add('open');
}

function closeModal() {
    editModal.classList.remove('open');
}

document.getElementById('closeModalBtn').onclick = closeModal;
document.getElementById('cancelModalBtn').onclick = closeModal;

document.getElementById('saveBtn').onclick = () => {
    config.buttons[editingIndex] = {
        label: btnLabel.value,
        icon: btnIconInput.value,
        color: btnColor.value,
        action: btnAction.value,
        payload: btnPayload.value
    };
    saveConfig();
    renderGrid();
    closeModal();
};

document.getElementById('deleteBtn').onclick = () => {
    delete config.buttons[editingIndex];
    saveConfig();
    renderGrid();
    closeModal();
};

async function keepAwake() {
    try {
        if ('wakeLock' in navigator) await navigator.wakeLock.request('screen');
    } catch (e) { }
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') keepAwake();
    else stopActiveHold();
});

fetchConfig();
connectWS();
keepAwake();