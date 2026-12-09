// Player settings sync: restore the player's own settings before the game starts and upload them after it closes,
// so a PC that wipes itself (PC bang) keeps options, mod settings, minimap waypoints and JEI bookmarks.
// The server (mc-manager /sync) decides which files belong to the player and checks the Minecraft access token.
const AdmZip            = require('adm-zip')
const fs                = require('fs-extra')
const got               = require('got')
const path              = require('path')
const { LoggerUtil }    = require('helios-core')

const logger = LoggerUtil.getLogger('SettingsSync')
const SYNC_URL = 'https://mc.pongchi.kr/sync'

// Same rules as the server: ** matches anything including /, * matches anything but /.
function globToRegex(pattern) {
    let out = ''
    for(let i = 0; i < pattern.length;) {
        if(pattern.startsWith('**/', i)) { out += '(?:.*/)?'; i += 3 }
        else if(pattern.startsWith('**', i)) { out += '.*'; i += 2 }
        else if(pattern[i] === '*') { out += '[^/]*'; i += 1 }
        else if(pattern[i] === '?') { out += '[^/]'; i += 1 }
        else { out += pattern[i].replace(/[.+^${}()|[\]\\]/g, '\\$&'); i += 1 }
    }
    return new RegExp('^' + out + '$')
}

async function loadRules() {
    const res = await got(`${SYNC_URL}/patterns`, { timeout: { request: 15000 } }).json()
    return {
        patterns: res.patterns,
        regexes: res.patterns.map(globToRegex),
        maxBytes: res.maxBytes
    }
}

function isAllowed(rules, rel) {
    if(rel.startsWith('/') || rel.includes('\\') || rel.split('/').some(p => p === '' || p === '.' || p === '..')) {
        return false
    }
    return rules.regexes.some(r => r.test(rel))
}

async function walk(root, rel, out) {
    let entries
    try {
        entries = await fs.readdir(path.join(root, rel), { withFileTypes: true })
    } catch {
        return
    }
    for(const e of entries) {
        const child = rel ? `${rel}/${e.name}` : e.name
        if(e.isDirectory()) {
            await walk(root, child, out)
        } else if(e.isFile()) {
            out.push(child)
        }
    }
}

/**
 * Put the player's saved settings back into the instance folder.
 * @returns {Promise<number>} number of files restored (0 when nothing is saved yet)
 */
exports.restore = async function(instanceDir, serverId, accessToken) {
    const rules = await loadRules()
    const res = await got(`${SYNC_URL}/${encodeURIComponent(serverId)}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        responseType: 'buffer',
        throwHttpErrors: false,
        timeout: { request: 300000 }
    })
    if(res.statusCode === 404) {
        logger.info('No saved settings on the server yet.')
        return 0
    }
    if(res.statusCode !== 200) {
        throw new Error(`Settings download failed (${res.statusCode}): ${res.body.toString().slice(0, 200)}`)
    }
    const base = path.resolve(instanceDir) + path.sep
    let count = 0
    for(const entry of new AdmZip(res.body).getEntries()) {
        if(entry.isDirectory || !isAllowed(rules, entry.entryName)) {
            continue
        }
        const target = path.resolve(instanceDir, entry.entryName)
        if(!target.startsWith(base)) {
            continue
        }
        await fs.ensureDir(path.dirname(target))
        await fs.writeFile(target, entry.getData())
        count++
    }
    logger.info(`Restored ${count} settings files.`)
    return count
}

/**
 * Upload the player's settings from the instance folder.
 * @returns {Promise<number>} number of files uploaded
 */
exports.upload = async function(instanceDir, serverId, accessToken) {
    const rules = await loadRules()
    const roots = [...new Set(rules.patterns.map(p => p.split('/')[0]))]
    const files = []
    for(const r of roots) {
        if(r.includes('*')) {
            continue
        }
        const full = path.join(instanceDir, r)
        let stat
        try {
            stat = await fs.stat(full)
        } catch {
            continue
        }
        if(stat.isDirectory()) {
            await walk(instanceDir, r, files)
        } else if(stat.isFile()) {
            files.push(r)
        }
    }
    const zip = new AdmZip()
    let count = 0
    for(const rel of files) {
        if(!isAllowed(rules, rel)) {
            continue
        }
        zip.addFile(rel, await fs.readFile(path.join(instanceDir, rel)))
        count++
    }
    if(count === 0) {
        logger.info('No settings files to upload.')
        return 0
    }
    const body = zip.toBuffer()
    if(body.length > rules.maxBytes) {
        throw new Error(`Settings are too large to upload (${Math.round(body.length / 1048576)} MB).`)
    }
    const res = await got.put(`${SYNC_URL}/${encodeURIComponent(serverId)}`, {
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/zip' },
        body,
        throwHttpErrors: false,
        timeout: { request: 600000 }
    })
    if(res.statusCode !== 200) {
        throw new Error(`Settings upload failed (${res.statusCode}): ${res.body.slice(0, 200)}`)
    }
    logger.info(`Uploaded ${count} settings files (${Math.round(body.length / 1024)} KB).`)
    return count
}

/**
 * Send what the game left behind when it closed abnormally (crash report, JVM crash log, latest.log and the
 * game output the launcher saw) so the server owner can see why it crashed. Abnormal: an error exit code, a new
 * crash report, or no clean "Stopping!" at the end (killed or frozen).
 * @returns {Promise<string|null>} the crash report id, or null for a normal exit (its log is still sent as a session log)
 */
exports.reportCrash = async function(instanceDir, serverId, accessToken, info, output) {
    const since = info.startedAt - 5000
    const zip = new AdmZip()
    const addIfNew = async (rel, maxBytes) => {
        const full = path.join(instanceDir, rel)
        let stat
        try {
            stat = await fs.stat(full)
        } catch {
            return false
        }
        if(!stat.isFile() || stat.mtimeMs < since) {
            return false
        }
        let data = await fs.readFile(full)
        if(maxBytes && data.length > maxBytes) {
            data = data.subarray(data.length - maxBytes)
        }
        zip.addFile(rel, data)
        return true
    }
    const listNew = async (dir, test) => {
        try {
            return (await fs.readdir(path.join(instanceDir, dir))).filter(test).map(n => dir ? `${dir}/${n}` : n)
        } catch {
            return []
        }
    }
    let found = 0
    for(const rel of await listNew('crash-reports', n => /^crash-.*\.txt$/.test(n))) {
        if(await addIfNew(rel)) found++
    }
    for(const rel of await listNew('', n => /^hs_err_pid\d+\.log$/.test(n))) {
        if(await addIfNew(rel)) found++
    }
    await addIfNew('logs/latest.log', 8 * 1048576)

    // A normal quit ends with the game logging "Stopping!". Without it the game was killed or hung (a frozen
    // window closed from Windows), which leaves no crash report, so that counts as abnormal too.
    const STOPPED = /\]: Stopping!\s*$/m
    let cleanStop = (output || []).some(l => STOPPED.test(l))
    if(!cleanStop) {
        const log = zip.getEntry('logs/latest.log')
        cleanStop = log != null && STOPPED.test(log.getData().toString('utf8'))
    }
    const reasons = []
    if(info.exitCode !== 0) reasons.push(`exit code ${info.exitCode}`)
    if(found > 0) reasons.push('crash report')
    if(!cleanStop) reasons.push('no clean shutdown')
    // A normal exit still sends its log, quietly and to a separate place: players report "the game just closed"
    // while the game itself shut down cleanly, and only the log shows what made it stop.
    const session = reasons.length === 0
    if(session) {
        reasons.push('normal exit')
    }
    if(output && output.length) {
        zip.addFile('launcher.log', Buffer.from(output.join('\n'), 'utf8'))
    }
    zip.addFile('meta.json', Buffer.from(JSON.stringify(Object.assign({}, info, { crashFiles: found, reasons }), null, 2), 'utf8'))
    const res = await got.post(`${SYNC_URL}/crash/${encodeURIComponent(serverId)}${session ? '?kind=session' : ''}`, {
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/zip' },
        body: zip.toBuffer(),
        throwHttpErrors: false,
        timeout: { request: 120000 }
    })
    if(res.statusCode !== 200) {
        throw new Error(`Crash report upload failed (${res.statusCode}): ${res.body.slice(0, 200)}`)
    }
    const id = JSON.parse(res.body).id
    logger.info(`Sent ${session ? 'session log' : 'crash report'} ${id}.`)
    return session ? null : id
}
