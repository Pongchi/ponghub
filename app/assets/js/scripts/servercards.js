/**
 * Server cards on the main screen (replaces the small "• server name" link next to Play, which nobody noticed
 * was a button) and the "join server directly" switch under Play.
 */
const serverCardsList = document.getElementById('serverCardsList')
const autoConnectCheck = document.getElementById('autoConnectCheck')

let serverCardsBuilt = false

function escapeHtml(s){
    return String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;'}[c]))
}

function serverCardMeta(raw){
    // servermeta description is "<loader> <mc version>", e.g. "forge 1.20.1"
    return String(raw.description || '').toUpperCase()
}

// Poster: the server's own picture when the distribution has one, otherwise one of the bundled backgrounds,
// picked from the id so a server keeps the same picture.
const POSTER_COUNT = 8
function posterOf(raw){
    if(raw.poster){
        return escapeHtml(raw.poster)
    }
    let h = 0
    for(const c of String(raw.id)){
        h = (h * 31 + c.charCodeAt(0)) >>> 0
    }
    return `assets/images/backgrounds/${h % POSTER_COUNT}.jpg`
}

async function buildServerCards(){
    const distro = await DistroAPI.getDistribution()
    if(distro == null){
        return
    }
    serverCardsList.innerHTML = ''
    for(const serv of distro.servers){
        const raw = serv.rawServer
        const card = document.createElement('button')
        card.className = 'serverCard'
        card.setAttribute('servid', raw.id)
        card.style.backgroundImage = `url('${posterOf(raw)}')`
        card.innerHTML = `<div class="serverCardText">
                <span class="serverCardName">${escapeHtml(raw.name)}</span>
                <span class="serverCardMeta">${escapeHtml(serverCardMeta(raw))}</span>
                <span class="serverCardStatus"><i class="serverCardDot"></i><span class="serverCardStatusText">${Lang.queryJS('serverCards.checking')}</span></span>
            </div>`
        card.onclick = () => {
            card.blur()
            if(launchState !== 'idle' || card.hasAttribute('selected')){
                return
            }
            updateSelectedServer(serv)
            refreshServerStatus(true)
        }
        serverCardsList.appendChild(card)
    }
    serverCardsBuilt = true
    markSelectedServerCard()
    refreshServerCardStatuses()
}

function markSelectedServerCard(){
    const sel = ConfigManager.getSelectedServer()
    for(const card of serverCardsList.getElementsByClassName('serverCard')){
        if(card.getAttribute('servid') === sel){
            card.setAttribute('selected', '')
        } else {
            card.removeAttribute('selected')
        }
    }
}

async function refreshServerCardStatuses(){
    const distro = await DistroAPI.getDistribution()
    if(distro == null){
        return
    }
    for(const card of serverCardsList.getElementsByClassName('serverCard')){
        const serv = distro.getServerById(card.getAttribute('servid'))
        const text = card.querySelector('.serverCardStatusText')
        try {
            const stat = await getServerStatus(47, serv.hostname, serv.port)
            card.setAttribute('online', '')
            text.textContent = Lang.queryJS('serverCards.online', { online: stat.players.online, max: stat.players.max })
        } catch (err) {
            card.removeAttribute('online')
            text.textContent = Lang.queryJS('serverCards.offline')
        }
    }
}

// Every place that picks a server (startup, settings, old overlay) goes through updateSelectedServer.
const updateSelectedServerBase = updateSelectedServer
updateSelectedServer = function(serv){
    updateSelectedServerBase(serv)
    if(serverCardsBuilt){
        markSelectedServerCard()
    } else {
        buildServerCards()
    }
}
setInterval(refreshServerCardStatuses, 300000)

// Join server directly: the same setting as in Settings > Game, shown where it matters.
function syncAutoConnectToggle(){
    autoConnectCheck.checked = ConfigManager.getAutoConnect()
}
autoConnectCheck.onchange = () => {
    ConfigManager.setAutoConnect(autoConnectCheck.checked)
    ConfigManager.save()
}
syncAutoConnectToggle()

// Settings can change it too; read it again whenever the main screen comes back.
const switchViewBase = switchView
switchView = function(current, next, currentFadeTime, nextFadeTime, onCurrentFade, onNextFade){
    if(next === VIEWS.landing){
        syncAutoConnectToggle()
    }
    return switchViewBase(current, next, currentFadeTime, nextFadeTime, onCurrentFade, onNextFade)
}
