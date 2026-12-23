// The forum. Reads tables directly and makes every change through the functions in supabase/setup.sql.
// Buttons are only hidden here for convenience: the database is what enforces the rules.
//
// Addresses: #/  #/category/ID/PAGE  #/new/CATEGORY  #/thread/ID/PAGE (or /last)

const PER_PAGE = 20;
const AUTHOR = 'author:profiles(id, username, is_mod, is_banned)';

const view = document.getElementById('forum');
const accountBar = document.getElementById('account');
const drafts = {}; // Unsent text by address, kept while moving around the forum

let db = null;
let user = null; // Logged-in Discord account
let me = null;   // Its forum profile, once a username is picked
let renderId = 0;

// Text always goes in as text, never as HTML, because anyone can post
function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(child => child !== null && child !== false));
    return node;
}
const link = (text, href, className = '') => el('a', { textContent: text, href, className });
const button = (text, onclick, className = '') => el('button', { type: 'button', textContent: text, onclick, className });

function explain(err) {
    return /fetch|network/i.test(err.message) ? 'The forum could not be reached. Try again in a moment.' : err.message;
}

async function run(query) {
    const { data, error, count } = await query;
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return { data, count };
}
const call = async (name, args) => (await run(db.rpc(name, args))).data;

function formatDate(value) {
    return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function authorName(author) {
    if (!author) return el('span', { className: 'author', textContent: '[deleted]' });
    return el('span', { className: 'author' }, author.username,
        author.is_mod && el('span', { className: 'badge', textContent: 'Mod' }),
        author.is_banned && el('span', { className: 'badge', textContent: 'Banned' }));
}

/* ---------- Account ---------- */

async function logIn() {
    // Discord sends people back to the plain page, so remember where they were
    sessionStorage.setItem('forum-return', location.hash);
    const { error } = await db.auth.signInWithOAuth({
        provider: 'discord',
        options: { redirectTo: location.origin + location.pathname }
    });
    if (error) alert(explain(error));
}

async function loadAccount(session) {
    user = session?.user ?? null;
    me = null;
    if (user) me = (await run(db.from('profiles').select('id, username, is_mod, is_banned').eq('id', user.id).maybeSingle())).data;
    renderAccount();
}

function renderAccount() {
    if (!user) {
        accountBar.replaceChildren(el('span', { textContent: 'Log in to post.' }), button('Log in with Discord', logIn));
    } else if (!me) {
        accountBar.replaceChildren(createUsernameForm());
    } else {
        accountBar.replaceChildren(
            el('span', {}, 'Logged in as ', authorName(me)),
            button('Log out', () => db.auth.signOut()),
            button('Delete account', deleteAccount));
    }
}

function createUsernameForm() {
    const meta = user.user_metadata || {};
    const suggestion = String(meta.user_name || meta.full_name || meta.name || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20);
    const name = el('input', { id: 'username', value: suggestion, required: true, minLength: 3, maxLength: 20, autocomplete: 'off' });
    const agree = el('input', { type: 'checkbox', required: true });
    return createForm('Join the forum', async () => {
        await call('create_profile', { p_username: name.value.trim() });
        await loadAccount({ user });
        render();
    },
        el('p', { textContent: 'Pick a username. It is public and can\'t be changed later.' }),
        el('label', { htmlFor: 'username', textContent: 'Username' }), name,
        el('label', { className: 'check' }, agree, el('span', {}, 'I am 13 or older and agree to the ', link('rules and privacy notes', 'forum-info.html'), '.')),
        button('Log out', () => db.auth.signOut()));
}

async function deleteAccount() {
    if (!confirm('Delete your forum account for good? Your posts stay up without your name. Delete any you want gone first.')) return;
    try {
        await call('delete_account');
        // The account is gone, so only this browser needs to forget it
        await db.auth.signOut({ scope: 'local' });
    } catch (err) {
        alert(explain(err));
    }
}

/* ---------- Shared parts ---------- */

// The form stays as it was if sending fails, so nothing typed is lost
function createForm(submitText, onSubmit, ...fields) {
    const submit = el('button', { textContent: submitText });
    const error = el('p', { className: 'form-error' });
    error.setAttribute('role', 'alert');
    const form = el('form', { className: 'form' }, ...fields, submit, error);
    form.onsubmit = async event => {
        event.preventDefault();
        submit.disabled = true;
        error.textContent = '';
        try {
            await onSubmit();
        } catch (err) {
            error.textContent = explain(err);
        } finally {
            submit.disabled = false;
        }
    };
    return form;
}

function createField(tag, id, label, draftKey, props) {
    const field = el(tag, { id, required: true, value: drafts[draftKey] || '', ...props });
    field.oninput = () => { drafts[draftKey] = field.value; };
    return [el('label', { htmlFor: id, textContent: label }), field];
}

function createPager(page, pages, address) {
    if (pages <= 1) return null;
    const nav = el('nav', { className: 'pager' },
        page > 1 && link('Previous', `${address}/${page - 1}`),
        el('span', { textContent: `Page ${page} of ${pages}` }),
        page < pages && link('Next', `${address}/${page + 1}`));
    nav.setAttribute('aria-label', 'Pages');
    return nav;
}

function createHeading(title, ...crumbs) {
    const trail = el('nav', { className: 'crumbs' }, link('Forum', '#/'), ...crumbs.flatMap(crumb => [' / ', crumb]));
    trail.setAttribute('aria-label', 'Location');
    return [trail, el('h2', { textContent: title })];
}

// Runs a button's action, then shows the result of it
async function act(action) {
    try {
        await action();
        await render();
    } catch (err) {
        alert(explain(err));
    }
}

/* ---------- Pages ---------- */

async function categoryListPage() {
    const { data } = await run(db.from('categories').select('*').order('position').order('id'));
    if (!data.length) return [el('p', { className: 'quiet', textContent: 'There are no categories yet.' })];
    return [el('ul', { className: 'list' }, ...data.map(category =>
        el('li', {}, link(category.name, `#/category/${category.id}`, 'title'), el('p', { textContent: category.description }))))];
}

async function getCategory(id) {
    const { data } = await run(db.from('categories').select('*').eq('id', id).maybeSingle());
    if (!data) throw new Error('That category does not exist.');
    return data;
}

async function categoryPage(id, page) {
    const from = (page - 1) * PER_PAGE;
    const [category, threads] = await Promise.all([
        getCategory(id),
        run(db.from('threads').select(`*, ${AUTHOR}`, { count: 'exact' }).eq('category_id', id)
            .order('is_pinned', { ascending: false }).order('last_post_at', { ascending: false }).order('id', { ascending: false })
            .range(from, from + PER_PAGE - 1))
    ]);
    const canStart = me && !me.is_banned && (!category.mods_only || me.is_mod);
    return [
        ...createHeading(category.name),
        canStart && el('p', {}, link('Start a thread', `#/new/${id}`, 'action')),
        threads.data.length
            ? el('ul', { className: 'list' }, ...threads.data.map(createThreadRow))
            : el('p', { className: 'quiet', textContent: 'No threads here yet.' }),
        createPager(page, Math.ceil(threads.count / PER_PAGE), `#/category/${id}`)
    ];
}

function createThreadRow(thread) {
    const replies = `${thread.reply_count} ${thread.reply_count === 1 ? 'reply' : 'replies'}`;
    return el('li', {},
        link(thread.title, `#/thread/${thread.id}`, 'title'),
        thread.is_pinned && el('span', { className: 'badge', textContent: 'Pinned' }),
        thread.is_locked && el('span', { className: 'badge', textContent: 'Locked' }),
        el('p', {}, 'by ', authorName(thread.author), ` · ${replies} · last post ${formatDate(thread.last_post_at)}`));
}

async function newThreadPage(id) {
    const category = await getCategory(id);
    const heading = createHeading('Start a thread', link(category.name, `#/category/${id}`));
    if (!me) return [...heading, el('p', { textContent: user ? 'Pick a username above first.' : 'Log in above to start a thread.' })];
    const [titleKey, bodyKey] = [`title-${id}`, `body-${id}`];
    const title = createField('input', 'title', 'Title', titleKey, { minLength: 3, maxLength: 120, autocomplete: 'off' });
    const body = createField('textarea', 'body', 'Post', bodyKey, { maxLength: 5000, rows: 8 });
    return [...heading, createForm('Post thread', async () => {
        const thread = await call('create_thread', { p_category: id, p_title: title[1].value, p_body: body[1].value });
        earn('thread');
        delete drafts[titleKey];
        delete drafts[bodyKey];
        // Replaced, so going back doesn't return to the empty form
        location.replace(`#/thread/${thread}`);
    }, ...title, ...body)];
}

async function threadPage(id, wantedPage) {
    const { data: thread } = await run(db.from('threads').select('*, category:categories(id, name)').eq('id', id).maybeSingle());
    if (!thread) throw new Error('That thread does not exist. It may have been deleted.');
    const pages = Math.max(1, Math.ceil((thread.reply_count + 1) / PER_PAGE));
    const page = wantedPage === 'last' ? pages : Math.min(wantedPage, pages);
    const from = (page - 1) * PER_PAGE;
    const { data: posts } = await run(db.from('posts').select(`id, body, created_at, edited_at, ${AUTHOR}`)
        .eq('thread_id', id).order('id').range(from, from + PER_PAGE - 1));

    document.title = `${thread.title} - DEAXS ADVENTURE`;
    const setState = (pinned, locked) => act(() => call('set_thread_state', { p_thread: id, p_pinned: pinned, p_locked: locked }));
    return [
        ...createHeading(thread.title, link(thread.category.name, `#/category/${thread.category.id}`)),
        thread.is_locked && el('p', { className: 'quiet', textContent: 'This thread is locked.' }),
        me?.is_mod && el('div', { className: 'tools' },
            button(thread.is_pinned ? 'Unpin' : 'Pin', () => setState(!thread.is_pinned, thread.is_locked)),
            button(thread.is_locked ? 'Unlock' : 'Lock', () => setState(thread.is_pinned, !thread.is_locked))),
        ...posts.map((post, i) => createPost(post, thread, page === 1 && i === 0)),
        createPager(page, pages, `#/thread/${id}`),
        createReplyBox(thread)
    ];
}

function createPost(post, thread, isOpening) {
    const isMine = me && post.author?.id === me.id;
    const canChange = me && !me.is_banned && (me.is_mod || !thread.is_locked);
    const body = el('div', { className: 'post-body', textContent: post.body });
    const tools = el('div', { className: 'tools' });
    const article = el('article', { className: 'post' },
        el('div', { className: 'post-head' }, authorName(post.author),
            el('span', { className: 'date', textContent: formatDate(post.created_at) + (post.edited_at ? ' (edited)' : '') })),
        body, tools);

    if (isMine && canChange) {
        tools.append(button('Edit', () => {
            const field = el('textarea', { value: post.body, required: true, maxLength: 5000, rows: 6 });
            field.setAttribute('aria-label', 'Edit post');
            const form = createForm('Save', async () => {
                await call('edit_post', { p_post: post.id, p_body: field.value });
                await render();
            }, field, button('Cancel', () => { form.replaceWith(body); tools.hidden = false; }));
            body.replaceWith(form);
            tools.hidden = true;
            field.focus();
        }));
    }
    if (canChange && (isMine || me.is_mod)) {
        tools.append(button(isOpening ? 'Delete thread' : 'Delete', () => {
            if (!confirm(isOpening ? 'Delete this whole thread for good?' : 'Delete this post for good?')) return;
            act(async () => {
                const threadIsGone = await call('delete_post', { p_post: post.id });
                if (threadIsGone) history.replaceState(null, '', `#/category/${thread.category.id}`);
            });
        }));
    }
    if (me?.is_mod && post.author && !post.author.is_mod) {
        const { id, username, is_banned: isBanned } = post.author;
        tools.append(button(isBanned ? 'Unban' : 'Ban', () => {
            if (!isBanned && !confirm(`Ban ${username} from posting? Their posts stay up.`)) return;
            act(() => call('set_banned', { p_user: id, p_banned: !isBanned }));
        }));
    }
    return article;
}

function createReplyBox(thread) {
    if (me?.is_banned) return el('p', { className: 'quiet', textContent: 'Your account is banned from posting.' });
    if (thread.is_locked && !me?.is_mod) return null;
    if (!me) return el('p', { className: 'quiet', textContent: user ? 'Pick a username above to reply.' : 'Log in above to reply.' });
    const key = `reply-${thread.id}`;
    const field = createField('textarea', 'reply', 'Reply', key, { maxLength: 5000, rows: 5 });
    return createForm('Post reply', async () => {
        await call('create_post', { p_thread: thread.id, p_body: field[1].value });
        earn('reply');
        delete drafts[key];
        history.replaceState(null, '', `#/thread/${thread.id}/last`);
        await render();
        [...view.querySelectorAll('.post')].pop()?.scrollIntoView({ block: 'center' });
    }, ...field);
}

/* ---------- Start ---------- */

async function render() {
    const id = ++renderId;
    const [, name = '', target, pageText] = location.hash.split('/');
    const number = Number(target);
    const page = pageText === 'last' ? 'last' : Math.max(1, parseInt(pageText, 10) || 1);
    document.title = 'Forum - DEAXS ADVENTURE';
    let content;
    try {
        if (name === 'category' && number) content = await categoryPage(number, page === 'last' ? 1 : page);
        else if (name === 'new' && number) content = await newThreadPage(number);
        else if (name === 'thread' && number) content = await threadPage(number, page);
        else content = await categoryListPage();
    } catch (err) {
        // The list got shorter and this page of it no longer exists
        if (err.code === 'PGRST103' && page !== 1) return location.replace(`#/${name}/${target}`);
        content = [el('p', { className: 'quiet', textContent: explain(err) }), el('p', { className: 'quiet' }, link('Back to the forum', '#/'))];
    }
    // Something else was opened while this was loading
    if (id !== renderId) return;
    view.replaceChildren(...content.filter(Boolean));
}

function showMessage(text) {
    view.replaceChildren(el('p', { className: 'quiet', textContent: text }));
}

async function startForum() {
    if (!FORUM_URL || !FORUM_KEY) return showMessage('The forum is not open yet.');
    if (!window.supabase) return showMessage('The forum could not be loaded. Try refreshing the page.');

    // Discord reports a cancelled or failed login in the address
    const loginError = new URLSearchParams(location.search).get('error_description');
    db = window.supabase.createClient(FORUM_URL, FORUM_KEY, { auth: { flowType: 'pkce' } });
    const { data: { session } } = await db.auth.getSession();

    const returnTo = sessionStorage.getItem('forum-return');
    sessionStorage.removeItem('forum-return');
    if (returnTo !== null) history.replaceState(null, '', location.pathname + returnTo);

    try {
        await loadAccount(session);
    } catch (err) {
        return showMessage(explain(err));
    }
    if (loginError) accountBar.append(el('p', { className: 'form-error', textContent: `Login failed: ${loginError}` }));

    // Also fires when a login is renewed, which must not reset the page someone is typing in.
    // Supabase calls can hang inside this callback, so the work is done just after it.
    db.auth.onAuthStateChange((event, newSession) => {
        if ((newSession?.user.id ?? null) === (user?.id ?? null)) return;
        setTimeout(() => act(() => loadAccount(newSession)));
    });
    window.addEventListener('hashchange', async () => {
        await render();
        window.scrollTo(0, 0);
    });
    await render();
}
startForum();
