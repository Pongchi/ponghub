/**
 * Skin window: 3D preview, a local list of skins ("my skins") and applying one to the Microsoft account
 * through the Minecraft services API.
 */
const SkinView = (() => {
    const fsSkin = require('fs-extra')
    const pathSkin = require('path')
    const gotSkin = require('got')
    const skinview3d = require('./assets/js/libs/skinview3d.bundle.cjs')   // self-contained (three inside); the npm package's ESM imports three/examples, which the installer leaves out

    const PROFILE_API = 'https://api.minecraftservices.com/minecraft/profile'
    const dir = pathSkin.join(ConfigManager.getLauncherDirectory(), 'skins')
    const indexFile = pathSkin.join(dir, 'skins.json')

    const view = document.getElementById('skinView')
    const library = document.getElementById('skinLibrary')
    const message = document.getElementById('skinMessage')
    const applyButton = document.getElementById('skinApply')
    const fileInput = document.getElementById('skinFile')
    const modelButtons = Array.from(document.getElementsByClassName('skinModelButton'))

    let viewer = null
    let entries = []          // [{ id, file, model }] saved in skins.json, newest first
    let current = null        // { id: 'current', dataUrl, model } — the skin the account wears now
    let selected = null       // entry or current
    let model = 'default'
    let busy = false

    function say(text, error = false){
        message.textContent = text || ''
        message.toggleAttribute('error', !!error)
    }

    function loadIndex(){
        try {
            entries = fsSkin.readJsonSync(indexFile).filter(e => fsSkin.existsSync(pathSkin.join(dir, e.file)))
        } catch {
            entries = []
        }
    }

    function saveIndex(){
        fsSkin.ensureDirSync(dir)
        fsSkin.writeJsonSync(indexFile, entries, { spaces: 2 })
    }

    function dataUrlOf(buffer){
        return 'data:image/png;base64,' + buffer.toString('base64')
    }

    function entryDataUrl(e){
        return e.dataUrl || dataUrlOf(fsSkin.readFileSync(pathSkin.join(dir, e.file)))
    }

    function loadImage(src){
        return new Promise((resolve, reject) => {
            const img = new Image()
            img.onload = () => resolve(img)
            img.onerror = reject
            img.src = src
        })
    }

    // Flat front view (16x32) for the list: head, body, arms, legs, each with its outer layer.
    function frontView(img, slim){
        const c = document.createElement('canvas')
        c.width = 16
        c.height = 32
        const g = c.getContext('2d')
        g.imageSmoothingEnabled = false
        const legacy = img.height === 32
        const aw = slim ? 3 : 4
        const part = (sx, sy, w, h, dx, dy, mirror = false) => {
            if(mirror){
                g.save()
                g.translate(dx + w, dy)
                g.scale(-1, 1)
                g.drawImage(img, sx, sy, w, h, 0, 0, w, h)
                g.restore()
            } else {
                g.drawImage(img, sx, sy, w, h, dx, dy, w, h)
            }
        }
        part(8, 8, 8, 8, 4, 0)
        part(20, 20, 8, 12, 4, 8)
        part(44, 20, aw, 12, 4 - aw, 8)
        part(4, 20, 4, 12, 4, 20)
        if(legacy){
            part(44, 20, aw, 12, 12, 8, true)
            part(4, 20, 4, 12, 8, 20, true)
        } else {
            part(36, 52, aw, 12, 12, 8)
            part(20, 52, 4, 12, 8, 20)
            part(20, 36, 8, 12, 4, 8)
            part(44, 36, aw, 12, 4 - aw, 8)
            part(52, 52, aw, 12, 12, 8)
            part(4, 36, 4, 12, 4, 20)
            part(4, 52, 4, 12, 8, 20)
        }
        part(40, 8, 8, 8, 4, 0)
        return c.toDataURL()
    }

    async function renderLibrary(){
        library.innerHTML = ''
        const all = current ? [current, ...entries] : entries
        for(const e of all){
            const item = document.createElement('button')
            item.className = 'skinItem'
            if(selected && selected.id === e.id){
                item.setAttribute('selected', '')
            }
            try {
                const img = await loadImage(entryDataUrl(e))
                item.innerHTML = `<img src="${frontView(img, e.model === 'slim')}"/>`
            } catch {
                continue
            }
            if(e === current){
                const tag = document.createElement('span')
                tag.className = 'skinItemTag'
                tag.textContent = Lang.queryJS('skin.current')
                item.appendChild(tag)
            } else {
                const del = document.createElement('span')
                del.className = 'skinItemDelete'
                del.title = Lang.queryJS('skin.delete')
                del.innerHTML = '&#10005;'
                del.onclick = ev => {
                    ev.stopPropagation()
                    removeEntry(e)
                }
                item.appendChild(del)
            }
            item.onclick = () => select(e)
            library.appendChild(item)
        }
    }

    function setModel(m){
        model = m
        for(const b of modelButtons){
            b.toggleAttribute('selected', b.getAttribute('model') === m)
        }
        if(viewer && selected){
            viewer.loadSkin(entryDataUrl(selected), { model: m })
        }
    }

    async function select(e){
        selected = e
        model = e.model || 'default'
        setModel(model)
        for(const item of library.children){
            item.removeAttribute('selected')
        }
        const all = current ? [current, ...entries] : entries
        const idx = all.indexOf(e)
        if(library.children[idx]){
            library.children[idx].setAttribute('selected', '')
        }
        say('')
        updateApply()
    }

    function account(){
        return ConfigManager.getSelectedAccount()
    }

    function updateApply(){
        const acc = account()
        const can = acc != null && acc.type === 'microsoft'
        applyButton.disabled = busy || !can || selected == null || (selected === current && model === current.model)
        if(!can){
            say(Lang.queryJS('skin.microsoftOnly'))
        }
    }

    function removeEntry(e){
        entries = entries.filter(x => x !== e)
        fsSkin.removeSync(pathSkin.join(dir, e.file))
        saveIndex()
        if(selected === e){
            selected = current
            if(current){
                select(current)
            }
        }
        renderLibrary()
    }

    async function addFile(file){
        const buffer = await fsSkin.readFile(file)
        let img
        try {
            img = await loadImage(dataUrlOf(buffer))
        } catch {
            say(Lang.queryJS('skin.badFile'), true)
            return
        }
        if(img.width !== 64 || (img.height !== 64 && img.height !== 32)){
            say(Lang.queryJS('skin.badFile'), true)
            return
        }
        const id = Date.now().toString(36)
        fsSkin.ensureDirSync(dir)
        await fsSkin.writeFile(pathSkin.join(dir, id + '.png'), buffer)
        const e = { id, file: id + '.png', model: 'default' }
        entries.unshift(e)
        saveIndex()
        await renderLibrary()
        select(e)
    }

    async function fetchCurrent(){
        const acc = account()
        current = null
        if(acc == null || acc.type !== 'microsoft'){
            return
        }
        try {
            const token = await freshAccessToken(acc.accessToken)
            const profile = await gotSkin(PROFILE_API, { headers: { Authorization: 'Bearer ' + token }, timeout: { request: 15000 } }).json()
            const skin = (profile.skins || []).find(s => s.state === 'ACTIVE')
            if(skin){
                const png = await gotSkin(skin.url.replace(/^http:/, 'https:'), { timeout: { request: 15000 } }).buffer()
                current = { id: 'current', dataUrl: dataUrlOf(png), model: skin.variant === 'SLIM' ? 'slim' : 'default' }
            }
        } catch (err) {
            console.warn('Could not load the current skin', err)
            say(Lang.queryJS('skin.noCurrent'), true)
        }
    }

    async function apply(){
        const acc = account()
        if(busy || selected == null || acc == null || acc.type !== 'microsoft'){
            return
        }
        busy = true
        updateApply()
        say(Lang.queryJS('skin.applying'))
        try {
            const token = await freshAccessToken(acc.accessToken)
            const png = Buffer.from(entryDataUrl(selected).split(',')[1], 'base64')
            // multipart/form-data by hand: the packaged launcher only has its own dependencies
            const boundary = '----PongHubSkin' + Date.now().toString(16)
            const variant = model === 'slim' ? 'slim' : 'classic'
            const body = Buffer.concat([
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="variant"\r\n\r\n${variant}\r\n`
                    + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="skin.png"\r\nContent-Type: image/png\r\n\r\n`),
                png,
                Buffer.from(`\r\n--${boundary}--\r\n`)
            ])
            await gotSkin.post(PROFILE_API + '/skins', {
                headers: { Authorization: 'Bearer ' + token, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
                body,
                timeout: { request: 30000 }
            })
            selected.model = model
            if(selected !== current){
                saveIndex()
            }
            current = { id: 'current', dataUrl: dataUrlOf(png), model }
            selected = current
            await renderLibrary()
            select(current)
            say(Lang.queryJS('skin.applied'))
            // the avatar picture comes from a cache keyed by uuid; ask again with a fresh query
            document.getElementById('avatarContainer').style.backgroundImage = `url('https://mc-heads.net/avatar/${acc.uuid}/64?t=${Date.now()}')`
        } catch (err) {
            console.warn('Could not apply the skin', err)
            const code = err.response && err.response.statusCode
            say(Lang.queryJS(code === 401 ? 'skin.loginExpired' : 'skin.failed'), true)
        } finally {
            busy = false
            updateApply()
        }
    }

    async function open(){
        view.style.display = 'flex'
        $('#skinView').hide().fadeIn(200)
        if(viewer == null){
            const canvas = document.getElementById('skinCanvas')
            viewer = new skinview3d.SkinViewer({ canvas, width: 220, height: 300 })
            viewer.zoom = 0.8
            viewer.fov = 50
            viewer.animation = new skinview3d.IdleAnimation()
            viewer.autoRotate = true
            viewer.autoRotateSpeed = 0.6
        }
        viewer.renderPaused = false
        loadIndex()
        selected = null
        say(Lang.queryJS('skin.loading'))
        await renderLibrary()
        await fetchCurrent()
        await renderLibrary()
        const first = current || entries[0]
        if(first){
            select(first)
        } else {
            say(Lang.queryJS('skin.pick'))
            updateApply()
        }
    }

    function close(){
        $('#skinView').fadeOut(200, () => {
            if(viewer){
                viewer.renderPaused = true
            }
        })
    }

    document.getElementById('skinMediaButton').onclick = e => {
        e.currentTarget.blur()
        open()
    }
    document.getElementById('skinClose').onclick = close
    view.onclick = e => {
        if(e.target === view){
            close()
        }
    }
    document.getElementById('skinAdd').onclick = () => fileInput.click()
    fileInput.onchange = () => {
        if(fileInput.files[0]){
            addFile(require('electron').webUtils.getPathForFile(fileInput.files[0]))
        }
        fileInput.value = ''
    }
    applyButton.onclick = apply
    for(const b of modelButtons){
        b.onclick = () => {
            setModel(b.getAttribute('model'))
            updateApply()
        }
    }
    document.addEventListener('keydown', e => {
        if(e.key === 'Escape' && view.style.display !== 'none'){
            close()
        }
    })

    return { open, close, addFile }
})()
