// Shared by every page of the site: reader settings, border art, side menu and comic blocks.
// Load it at the end of the body. Pages read the site's data with: const data = await siteData;

const isPreview = new URLSearchParams(window.location.search).has('preview') && window.parent !== window;

/* ---------- Settings ---------- */

// Saved value -> class on the body. Values without a class are the defaults.
const SETTINGS = {
    font: { serif: 'font-serif', sans: 'font-sans' },
    size: { small: 'size-small', large: 'size-large' }
};

let borderChoices = null; // { borders, activeBorder } once the site's data has loaded
let shownBorder = null;

function applySettings() {
    // The palettes are in site.css
    document.documentElement.dataset.palette = localStorage.getItem('reader-mode') || 'dark';
    for (const [name, classes] of Object.entries(SETTINGS)) {
        const saved = localStorage.getItem(`reader-${name}`);
        for (const [value, className] of Object.entries(classes)) {
            document.body.classList.toggle(className, saved === value);
        }
    }
    if (borderChoices) applyBorder();
}

// The reader's choice is a theme id or 'none'. Anything else, such as a removed theme, means the site's default.
function applyBorder() {
    const { borders = [], activeBorder } = borderChoices;
    const saved = localStorage.getItem('reader-border');
    // activeBorder is a theme id, or null for blank. Until one is picked, the first theme is used.
    const siteDefault = activeBorder === undefined ? borders[0] : borders.find(b => b.id === activeBorder);
    const theme = saved === 'none' ? undefined : borders.find(b => b.id === saved) || siteDefault;
    if (theme === shownBorder) return;
    shownBorder = theme;
    showBorder(theme);
}
applySettings();
// Going back can show a stored copy of the page from before a setting was changed
window.addEventListener('pageshow', applySettings);

/* ---------- Border art ---------- */

for (const side of ['left', 'right']) {
    const container = document.createElement('div');
    container.className = 'border-side';
    container.id = `border-${side}`;
    container.setAttribute('aria-hidden', 'true');
    document.body.prepend(container);
}

// Border art. Looping pieces move at a fraction of the scroll speed, static ones stay put on the screen.
const BORDER_SPEEDS = { slow: 0.2, medium: 0.5, fast: 0.8 };
const BORDER_MIN_WIDTH = 160; // Below this, art is cropped instead of shrunk further
let borderPieces = [];

function showBorder(theme) {
    borderPieces = [];
    for (const side of ['left', 'right']) {
        const container = document.getElementById(`border-${side}`);
        container.replaceChildren();
        // The first layer in the list is the front one, so it is added last
        for (const layer of [...(theme?.layers || [])].reverse()) {
            const src = layer[side] || layer.left;
            const node = document.createElement('div');
            node.className = `border-piece ${layer.type}`;
            const piece = { node, layer, mirrored: side === 'right' && !layer.right, ratio: 0, height: 0 };
            const image = new Image();
            image.onload = () => {
                if (!image.naturalWidth) return;
                piece.ratio = image.naturalHeight / image.naturalWidth;
                node.style.backgroundImage = `url(${JSON.stringify(src)})`;
                layoutBorder();
            };
            image.src = src;
            container.append(node);
            borderPieces.push(piece);
        }
    }
}

function layoutBorder() {
    const space = document.getElementById('border-left').getBoundingClientRect().width;
    const width = Math.max(BORDER_MIN_WIDTH, Math.ceil(space));
    for (const piece of borderPieces) {
        if (!piece.ratio) continue;
        const { node, layer } = piece;
        // Whole pixels, so no hairline gaps show between repeats
        const height = piece.height = Math.max(1, Math.round(width * piece.ratio));
        node.style.width = `${width}px`;
        node.style.backgroundSize = `${width}px ${height}px`;
        if (layer.type === 'loop') {
            node.style.height = `calc(100% + ${height}px)`;
        } else {
            node.style.height = `${height}px`;
            if (layer.position === 'top') node.style.top = 0;
            else if (layer.position === 'middle') node.style.top = `calc(50% - ${height / 2}px)`;
            else node.style.bottom = 0;
        }
    }
    moveBorder();
}

function moveBorder() {
    for (const { node, layer, mirrored, height } of borderPieces) {
        if (!height) continue;
        const flip = mirrored ? ' scaleX(-1)' : '';
        if (layer.type !== 'loop') {
            node.style.transform = flip;
            continue;
        }
        const scrolled = Math.max(0, window.scrollY) * (BORDER_SPEEDS[layer.speed] ?? BORDER_SPEEDS.medium);
        node.style.transform = `translateY(${-(scrolled % height)}px)${flip}`;
    }
}

window.addEventListener('scroll', moveBorder, { passive: true });
new ResizeObserver(layoutBorder).observe(document.getElementById('border-left'));

/* ---------- Side menu ---------- */

const MENU = [
    ['Home', 'index.html'],
    ['Forum', 'forum.html'],
    ['Music', 'music.html'],
    ['Socials', 'socials.html'],
    ['Settings', 'settings.html'],
    ['Extras', 'extras.html']
];

function createMenuButton(label, path) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu-button';
    button.setAttribute('aria-label', label);
    button.innerHTML = `<svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="${path}"/></svg>`;
    return button;
}

function addMenu() {
    const menu = document.createElement('dialog');
    menu.className = 'site-menu';
    menu.setAttribute('aria-label', 'Menu');

    const close = createMenuButton('Close menu', 'M5 5l14 14M19 5L5 19');
    close.onclick = () => menu.close();
    const nav = document.createElement('nav');
    for (const [name, href] of MENU) {
        const link = document.createElement('a');
        link.href = href;
        link.textContent = name;
        if (href === `${document.body.dataset.page}.html`) link.setAttribute('aria-current', 'page');
        nav.append(link);
    }
    menu.append(close, nav);
    // A click outside the panel lands on the dialog itself, beyond its edge
    menu.onclick = event => {
        if (event.target === menu && event.clientX > menu.getBoundingClientRect().right) menu.close();
    };
    // Otherwise going back would show the page with its menu still open
    window.addEventListener('pagehide', () => menu.close());

    const open = createMenuButton('Open menu', 'M3 6h18M3 12h18M3 18h18');
    open.onclick = () => menu.showModal();
    document.body.prepend(open, menu);
}
// The admin preview should stay on the page being previewed
if (!isPreview) addMenu();

/* ---------- Progress and achievements ---------- */

// Kept only in this browser and never sent anywhere. Clearing the browser's site data clears it.
const ACHIEVEMENTS = [
    { id: 'caught-up', name: 'All Caught Up', text: 'Reach the newest page of the comic.' },
    { id: 'videos', name: 'Front Row Seat', text: 'Watch every video in the comic to the end.' },
    { id: 'music', name: 'Now Playing', text: 'Listen to a song on the Music page.' },
    { id: 'thread', name: 'Conversation Starter', text: 'Start a thread on the forum.' },
    { id: 'reply', name: 'Talking Back', text: 'Reply to a thread on the forum.' },
    { id: 'green', name: 'Green', text: 'Type "green" while reading the comic.', hint: 'Type the right word while reading the comic.' }
];

// YouTube id of a song -> comic page whose video unlocks it. Songs that aren't listed are never locked.
// Songs added in the admin panel are put in here too, once the site's data has loaded.
const SONG_PAGES = {
    'XBP8zXm_QE4': 12, // RSIDNT
    'SOcFGAbFMes': 21, // An Absolute Banger
    '1xLxNit0Otk': 28, // Displacement
    'a-hNUuFkirU': 30, // Cubescape
    'NkcT_uZ4lYo': 35, // Metal Deaxs?
    'URokiaqs1CY': 49, // Braindead Fanfare
    'fvmh_Y6a5ls': 53, // Mystic Evisceration
    'vwf7TYNk53o': 66, // L
    'lAxnyVUlgOU': 67, // Some Sort of The Vision...
    'odRCFQKpDc0': 68, // Lachrymogenic
    'WkyHCWYA_mI': 73, // Trichromacy
    'L0mWEAk1I0s': 80, // Take 5 (RSIDNT Edition)
    '1txAzqVojHs': 84, // Misinterpretation - Igroter
    'VaPxMOlqJy4': 89, // Another Time
    '6Lzm5d6xWiU': 94  // CTIZN
};

// latestPage: furthest comic page opened. visited: other pages, with when they were last opened.
// videos: comic pages whose video was watched to the end. achievements: with when each was earned.
function readProgress() {
    let saved = null;
    try {
        saved = JSON.parse(localStorage.getItem('progress'));
    } catch (err) { /* Unreadable, so start over */ }
    return { firstVisit: Date.now(), latestPage: 0, visited: {}, videos: {}, songs: {}, achievements: {}, ...saved };
}

function updateProgress(change) {
    if (isPreview) return;
    // Read again every time, because another tab may have changed it
    const progress = readProgress();
    change(progress);
    localStorage.setItem('progress', JSON.stringify(progress));
}

const isSongLocked = id => id in SONG_PAGES && !readProgress().videos[SONG_PAGES[id]];

function earn(id) {
    if (isPreview || readProgress().achievements[id]) return;
    updateProgress(progress => { progress.achievements[id] = Date.now(); });
    showToast('Achievement unlocked', ACHIEVEMENTS.find(a => a.id === id).name, 'extras.html');
}

const toasts = document.createElement('div');
toasts.className = 'toasts';
toasts.setAttribute('role', 'status');
document.body.append(toasts);

function showToast(title, text, href) {
    // A full screen video would hide it
    if (document.fullscreenElement) {
        document.addEventListener('fullscreenchange', () => showToast(title, text, href), { once: true });
        return;
    }
    const toast = document.createElement('a');
    toast.className = 'toast';
    toast.href = href;
    const heading = document.createElement('strong');
    heading.textContent = title;
    toast.append(heading, text);
    toasts.append(toast);
    setTimeout(() => toast.remove(), 7000);
}

updateProgress(progress => {
    const name = document.body.dataset.page;
    if (name !== 'read') progress.visited[name] = Date.now();
});

/* ---------- Comic blocks ---------- */

function escapeHtml(text) {
    return text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function parseColors(text) {
    return escapeHtml(text).replace(/\[(.*?)\|(.*?)(?:\|(.*?))?\]/g, (match, name, color, highlight) => {
        let style = `color:${color.trim()}; font-weight:bold;`;
        if (highlight) {
            style += `background-color:${highlight.trim()}; padding: 0 4px; border-radius: 2px;`;
        }
        return `<span style="${style}">${name}</span>`;
    });
}

function createBlock(block) {
    const div = document.createElement('div');
    div.className = "content-block";
    if (block.type === 'image') {
        const img = document.createElement('img');
        img.alt = "Panel";
        img.src = block.value;
        div.appendChild(img);
    } else if (block.type === 'video') {
        const video = document.createElement('video');
        video.controls = true;
        video.src = block.value;
        div.appendChild(video);
    } else if (block.type === 'text') {
        div.className += " text-block";
        div.innerHTML = parseColors(block.value);
    } else if (block.type === 'dialogue') {
        div.className += " dialogue-box";
        div.innerHTML = parseColors(block.value);
    }
    return div;
}

/* ---------- Data ---------- */

async function loadSiteData() {
    const res = await fetch(`assets/data.json?t=${Date.now()}`);
    const data = await res.json();
    borderChoices = { borders: data.borders, activeBorder: data.activeBorder };
    applyBorder();
    for (const { id, page } of data.music?.songs || []) {
        if (page === null) delete SONG_PAGES[id];
        else SONG_PAGES[id] = page;
    }
    return data;
}
// In a preview, the admin panel sends the data instead
const siteData = isPreview ? null : loadSiteData();
