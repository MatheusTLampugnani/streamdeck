const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { keyboard, Key } = require('@nut-tree-fork/nut-js');
const DiscordRPC = require('discord-rpc');
const { default: OBSWebSocket } = require('obs-websocket-js');

keyboard.config.autoDelayMs = 15;

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const CONFIG_PATH = path.join(__dirname, 'config.json');
const INTEGRATIONS_PATH = path.join(__dirname, 'integrations.json');
const TOKEN_PATH = path.join(__dirname, 'discord-token.json');

let liveState = {
    discordConnected: false,
    discordMute: false,
    discordDeaf: false,
    obsConnected: false,
    obsRecording: false
};

function broadcast(obj) {
    const msg = JSON.stringify(obj);
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) client.send(msg);
    });
}

// --- INTEGRAÇÃO DISCORD RPC (DIRETA) ---
let rpc = null;
async function initDiscord() {
    if (!fs.existsSync(INTEGRATIONS_PATH)) return;
    const { discord } = JSON.parse(fs.readFileSync(INTEGRATIONS_PATH, 'utf-8'));
    if (!discord?.enabled || !discord.clientId || discord.clientId.startsWith('SEU_')) return;

    rpc = new DiscordRPC.Client({ transport: 'ipc' });

    rpc.on('ready', async () => {
        liveState.discordConnected = true;
        console.log('Discord RPC conectado diretamente!');
        try {
            const voice = await rpc.getVoiceSettings();
            liveState.discordMute = voice.mute;
            liveState.discordDeaf = voice.deaf;
        } catch (_) { }
        broadcast({ type: 'STATE_UPDATE', state: liveState });

        rpc.subscribe('VOICE_SETTINGS_UPDATE', (data) => {
            liveState.discordMute = data.mute;
            liveState.discordDeaf = data.deaf;
            broadcast({ type: 'STATE_UPDATE', state: liveState });
        });
    });

    rpc.on('disconnected', () => {
        liveState.discordConnected = false;
        broadcast({ type: 'STATE_UPDATE', state: liveState });
        setTimeout(initDiscord, 5000);
    });

    const savedToken = fs.existsSync(TOKEN_PATH)
        ? JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf-8')).accessToken
        : undefined;

    try {
        const auth = await rpc.login({
            clientId: discord.clientId,
            clientSecret: discord.clientSecret,
            accessToken: savedToken,
            scopes: ['rpc', 'rpc.voice.read', 'rpc.voice.write'],
            redirectUri: 'http://127.0.0.1'
        });
        if (auth?.accessToken) {
            fs.writeFileSync(TOKEN_PATH, JSON.stringify({ accessToken: auth.accessToken }));
        }
    } catch (err) {
        console.error('Erro detalhado Discord RPC:', err.message || err);
        if (fs.existsSync(TOKEN_PATH)) fs.unlinkSync(TOKEN_PATH);
        setTimeout(initDiscord, 5000);
    }
}

// --- INTEGRAÇÃO OBS STUDIO (DIRETA) ---
const obs = new OBSWebSocket();
async function initOBS() {
    if (!fs.existsSync(INTEGRATIONS_PATH)) return;
    const { obs: obsCfg } = JSON.parse(fs.readFileSync(INTEGRATIONS_PATH, 'utf-8'));
    if (!obsCfg?.enabled) return;

    try {
        await obs.connect(obsCfg.url, obsCfg.password || undefined);
        liveState.obsConnected = true;
        console.log('OBS Studio conectado diretamente!');
        broadcast({ type: 'STATE_UPDATE', state: liveState });
    } catch (_) {
        liveState.obsConnected = false;
        setTimeout(initOBS, 5000);
    }
}

obs.on('ConnectionClosed', () => {
    liveState.obsConnected = false;
    broadcast({ type: 'STATE_UPDATE', state: liveState });
    setTimeout(initOBS, 5000);
});

// --- CONFIGURAÇÃO PADRÃO DOS BOTÕES ---
const DEFAULT_CONFIG = {
    cols: 5,
    rows: 3,
    buttons: {
        "0": { label: "Mic Discord", icon: "mic", color: "#10b981", action: "DISCORD_MUTE", payload: "" },
        "1": { label: "Áudio Discord", icon: "headphones", color: "#3b82f6", action: "DISCORD_DEAF", payload: "" },
        "2": { label: "Play / Pause", icon: "play", color: "#1DB954", action: "MEDIA", payload: "AudioPlay" },
        "3": { label: "Próxima", icon: "skip-forward", color: "#1DB954", action: "MEDIA", payload: "AudioNext" },
        "4": { label: "Mudo PC", icon: "volume-x", color: "#ef4444", action: "MEDIA", payload: "AudioMute" },
        "5": { label: "Vol +", icon: "volume-2", color: "#6366f1", action: "MEDIA", payload: "AudioVolUp" },
        "6": { label: "Vol -", icon: "volume-1", color: "#6366f1", action: "MEDIA", payload: "AudioVolDown" },
        "7": { label: "Spotify", icon: "music", color: "#1DB954", action: "OPEN_APP", payload: "spotify:" },
        "8": { label: "Terminal", icon: "terminal", color: "#eab308", action: "OPEN_APP", payload: "wt.exe" },
        "9": { label: "Atalho Custom", icon: "gamepad", color: "#8b5cf6", action: "SHORTCUT", payload: "F13" }
    }
};

function loadConfig() {
    if (!fs.existsSync(CONFIG_PATH)) {
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2));
        return DEFAULT_CONFIG;
    }
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
}

app.get('/api/config', (req, res) => res.json(loadConfig()));

app.post('/api/config', (req, res) => {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(req.body, null, 2));
    broadcast({ type: 'CONFIG_UPDATED', config: req.body });
    res.json({ ok: true });
});

// Disparo nativo de teclas (F13..F20 ou combinações nut-js)
async function executeShortcut(payload) {
    if (!payload) return;
    const fKeyMap = {
        F13: 0x7C, F14: 0x7D, F15: 0x7E, F16: 0x7F,
        F17: 0x80, F18: 0x81, F19: 0x82, F20: 0x83
    };
    const upper = payload.trim().toUpperCase();
    if (fKeyMap[upper]) {
        const vk = fKeyMap[upper];
        const ps = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class K{[DllImport("user32.dll")]public static extern void keybd_event(byte v,byte s,uint f,UIntPtr e);}';[K]::keybd_event(${vk},0,0,[UIntPtr]::Zero);Start-Sleep -Milliseconds 40;[K]::keybd_event(${vk},0,2,[UIntPtr]::Zero);`;
        exec(`powershell -NoProfile -WindowStyle Hidden -Command "${ps}"`);
        return;
    }

    const keys = payload.split('+').map((k) => Key[k.trim()]).filter((k) => k !== undefined);
    if (keys.length) {
        for (const k of keys) await keyboard.pressKey(k);
        await new Promise((r) => setTimeout(r, 50));
        for (const k of [...keys].reverse()) await keyboard.releaseKey(k);
    }
}

// --- EXECUÇÃO DOS COMANDOS ---
wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'STATE_UPDATE', state: liveState }));

    ws.on('message', async (raw) => {
        const data = JSON.parse(raw);
        if (data.type !== 'EXECUTE') return;

        const { action, payload } = data;
        try {
            switch (action) {
                case 'DISCORD_MUTE':
                    if (rpc && liveState.discordConnected) {
                        const nextMute = !liveState.discordMute;
                        await rpc.setVoiceSettings({ mute: nextMute });
                        liveState.discordMute = nextMute;
                        broadcast({ type: 'STATE_UPDATE', state: liveState });
                    }
                    break;

                case 'DISCORD_DEAF':
                    if (rpc && liveState.discordConnected) {
                        const nextDeaf = !liveState.discordDeaf;
                        await rpc.setVoiceSettings({ deaf: nextDeaf });
                        liveState.discordDeaf = nextDeaf;
                        broadcast({ type: 'STATE_UPDATE', state: liveState });
                    }
                    break;

                case 'OBS_SCENE':
                    if (liveState.obsConnected && payload) {
                        await obs.call('SetCurrentProgramScene', { sceneName: payload });
                    }
                    break;

                case 'OBS_RECORD':
                    if (liveState.obsConnected) {
                        await obs.call('ToggleRecord');
                    }
                    break;

                case 'MEDIA':
                    if (Key[payload]) await keyboard.type(Key[payload]);
                    break;

                case 'SHORTCUT':
                    await executeShortcut(payload);
                    break;

                case 'OPEN_APP':
                    if (payload) exec(`start "" "${payload}"`);
                    break;

                case 'TEXT':
                    if (payload) await keyboard.type(payload);
                    break;
            }
        } catch (err) {
            console.error('Erro ao executar ação:', err.message);
        }
    });
});

const PORT = 8080;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Stream Deck ativo em http://localhost:${PORT}`);
    initDiscord();
    initOBS();
});