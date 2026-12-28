// ============================================================
// Админ-панель: создание тем, управление, результаты
// ============================================================

import { firebaseConfig } from './config.js';
import { sanitizeHtml } from './sanitize.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  writeBatch,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);

let topics = [];
let selectedTopicId = null;
let durationMode = 'hours'; // hours | datetime | forever
let extendTopic = null;
let timersInterval = null;
let busy = false; // защита от двойного нажатия

// ---------- Тост ----------
let toastTimer = null;
function toast(message, type = '') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// ---------- Время ----------
function formatDateTime(date) {
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatRemaining(ms) {
  if (ms <= 0) return 'время вышло';
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return days > 0 ? `${days} д ${hours} ч` : hours > 0 ? `${hours} ч ${mm} мин` : `${minutes} мин ${ss} с`;
}

function getEndsAtMillis(topic) {
  return topic?.endsAt?.toMillis?.() ?? null;
}

function isExpired(topic) {
  const endsAt = getEndsAtMillis(topic);
  return endsAt !== null && endsAt <= Date.now();
}

// Возвращает значение для <input type="datetime-local"> с учётом смещения времени
function toDatetimeLocal(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// ---------- Вход ----------
async function handleLogin() {
  const email = $('login-email').value.trim();
  const password = $('login-password').value;

  if (!email || !password) return toast('Введите email и пароль', 'error');

  const btn = $('login-btn');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Входим…';

  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    console.error(err);
    const messages = {
      'auth/invalid-credential': 'Неверный email или пароль',
      'auth/invalid-email': 'Некорректный email',
      'auth/too-many-requests': 'Слишком много попыток. Попробуйте позже',
      'auth/network-request-failed': 'Нет соединения с интернетом'
    };
    toast(messages[err.code] || 'Ошибка входа: ' + err.code, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-right-to-bracket"></i> Войти';
  }
}

// ---------- Форма новой темы ----------
function addOptionInput(value = '') {
  const row = document.createElement('div');
  row.className = 'option-input-row';

  const input = document.createElement('input');
  input.className = 'text-input option-value';
  input.type = 'text';
  input.maxLength = 120;
  input.placeholder = 'Вариант ответа';
  input.value = value;

  const remove = document.createElement('button');
  remove.className = 'icon-btn';
  remove.type = 'button';
  remove.title = 'Удалить вариант';
  remove.innerHTML = '<i class="fa-solid fa-xmark"></i>';
  remove.addEventListener('click', () => {
    if ($('new-options').children.length <= 2) {
      return toast('Минимум два варианта ответа', 'error');
    }
    row.remove();
  });

  row.appendChild(input);
  row.appendChild(remove);
  $('new-options').appendChild(row);
}

function setDurationMode(mode) {
  durationMode = mode;
  document.querySelectorAll('#duration-mode button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  $('duration-hours-wrap').classList.toggle('hidden', mode !== 'hours');
  $('duration-datetime-wrap').classList.toggle('hidden', mode !== 'datetime');
  updateDurationHint();
}

function updateDurationHint() {
  const endsAt = computeEndsAt();
  const hint = $('duration-hint');

  if (durationMode === 'forever') {
    hint.textContent = 'Голосование будет действовать, пока вы его не закроете.';
    return;
  }

  if (!endsAt) {
    hint.textContent = 'Укажите корректное время окончания.';
    return;
  }

  const remaining = endsAt.getTime() - Date.now();
  if (remaining <= 0) {
    hint.textContent = 'Время окончания уже прошло — выберите другое.';
    return;
  }

  hint.textContent = `Голосование до ${formatDateTime(endsAt)} · осталось ${formatRemaining(remaining)}`;
}

function computeEndsAt() {
  if (durationMode === 'forever') return null;

  if (durationMode === 'hours') {
    const hours = parseInt($('new-duration-hours').value, 10);
    if (!hours || hours < 1) return null;
    return new Date(Date.now() + hours * 3600 * 1000);
  }

  const value = $('new-datetime').value;
  if (!value) return null;
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

function resetForm() {
  $('new-question').value = '';
  $('new-description').innerHTML = '';
  $('new-options').innerHTML = '';
  addOptionInput();
  addOptionInput();
  $('new-duration-hours').value = '24';
  $('new-datetime').value = '';
  $('new-anonymous').checked = false;
  setDurationMode('hours');
}

// ---------- Редактор описания ----------
const DESCRIPTION_MAX_LENGTH = 5000;

function initDescriptionEditor() {
  const editor = $('new-description');

  document.querySelectorAll('.editor-btn').forEach((btn) => {
    // mousedown preventDefault сохраняет выделение текста в редакторе
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      editor.focus();
      const cmd = btn.dataset.cmd;

      if (cmd === 'createLink') {
        const url = prompt('Введите адрес ссылки (https://…)');
        if (url) document.execCommand('createLink', false, url);
      } else {
        document.execCommand(cmd, false, null);
      }
    });
  });

  // Вставка только простого текста — чтобы не тащить чужой HTML
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text);
  });
}

function getDescription() {
  const editor = $('new-description');
  const text = editor.textContent.trim();
  if (!text) return '';
  if (text.length > DESCRIPTION_MAX_LENGTH) {
    toast(`Описание слишком длинное (максимум ${DESCRIPTION_MAX_LENGTH} символов)`, 'error');
    return null;
  }
  return sanitizeHtml(editor.innerHTML).trim();
}

async function createTopic() {
  const question = $('new-question').value.trim();
  const description = getDescription();
  const options = Array.from(document.querySelectorAll('.option-value'))
    .map((input) => input.value.trim())
    .filter(Boolean);

  if (question.length < 3) return toast('Введите вопрос (минимум 3 символа)', 'error');
  if (description === null) return;
  if (options.length < 2) return toast('Нужно минимум 2 варианта ответа', 'error');

  const endsAt = computeEndsAt();
  if (durationMode !== 'forever' && !endsAt) {
    return toast('Укажите корректный срок голосования', 'error');
  }
  if (endsAt && endsAt.getTime() <= Date.now()) {
    return toast('Срок голосования уже прошёл', 'error');
  }

  const btn = $('create-topic-btn');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Создаём…';

  try {
    const data = {
      question,
      options,
      active: true,
      anonymous: $('new-anonymous').checked === true,
      createdAt: serverTimestamp()
    };
    if (description) data.description = description;
    if (endsAt) data.endsAt = endsAt;

    await addDoc(collection(db, 'topics'), data);

    resetForm();
    toast('Тема создана и запущена', 'success');
    await loadTopics();
  } catch (err) {
    console.error(err);
    toast('Не удалось создать тему: ' + err.code, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-rocket"></i> Создать и запустить';
  }
}

// ---------- Список тем ----------
async function loadTopics() {
  const snap = await getDocs(collection(db, 'topics'));
  topics = [];
  snap.forEach((d) => topics.push({ id: d.id, ...d.data() }));

  topics.sort((a, b) => {
    const ta = a.createdAt?.toMillis?.() ?? 0;
    const tb = b.createdAt?.toMillis?.() ?? 0;
    return tb - ta;
  });

  renderTopics();
}

function topicStatus(topic) {
  if (!topic.active) return { label: 'Закрыта', className: 'closed' };
  if (isExpired(topic)) return { label: 'Завершена', className: 'expired' };
  return { label: 'Активна', className: 'active' };
}

function renderTopics() {
  const list = $('topics-list');
  list.innerHTML = '';
  $('topics-empty').classList.toggle('hidden', topics.length > 0);

  topics.forEach((topic) => {
    const item = document.createElement('div');
    item.className = 'topic-item';

    const info = document.createElement('div');
    info.className = 'info';

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = topic.question;

    const sub = document.createElement('div');
    sub.className = 'topic-meta';
    sub.style.marginTop = '2px';

    const endsAt = getEndsAtMillis(topic);
    if (endsAt) {
      sub.innerHTML = `<i class="fa-regular fa-clock"></i> ${topic.options.length} вар. · `;
      const live = document.createElement('span');
      live.className = 'live-timer';
      live.dataset.endsat = endsAt;
      sub.appendChild(live);
    } else {
      sub.textContent = `${topic.options.length} вар. · бессрочно`;
    }

    if (topic.anonymous === true) {
      const anon = document.createElement('span');
      anon.className = 'anon-inline';
      anon.innerHTML = ' <i class="fa-solid fa-user-secret"></i> анонимное';
      sub.appendChild(anon);
    }

    info.appendChild(name);
    info.appendChild(sub);

    const badges = document.createElement('div');
    badges.className = 'topic-badges';

    const badge = document.createElement('span');
    const status = topicStatus(topic);
    badge.className = `badge ${status.className}`;
    badge.textContent = status.label;
    badges.appendChild(badge);

    const actions = document.createElement('div');
    actions.className = 'topic-actions';

    // Результаты
    const resultsBtn = document.createElement('button');
    resultsBtn.className = 'icon-btn';
    resultsBtn.title = 'Результаты';
    resultsBtn.innerHTML = '<i class="fa-solid fa-chart-simple"></i>';
    resultsBtn.addEventListener('click', () => showResults(topic.id));
    actions.appendChild(resultsBtn);

    // Продлить
    const extendBtn = document.createElement('button');
    extendBtn.className = 'icon-btn';
    extendBtn.title = 'Продлить голосование';
    extendBtn.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i>';
    extendBtn.addEventListener('click', () => openExtendModal(topic));
    actions.appendChild(extendBtn);

    // Активировать / закрыть
    const toggleBtn = document.createElement('button');
    toggleBtn.className = 'icon-btn';
    toggleBtn.title = topic.active ? 'Закрыть тему' : 'Сделать активной';
    toggleBtn.innerHTML = topic.active
      ? '<i class="fa-solid fa-pause"></i>'
      : '<i class="fa-solid fa-play"></i>';
    toggleBtn.addEventListener('click', () => toggleTopic(topic));
    actions.appendChild(toggleBtn);

    // Удалить
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'icon-btn';
    deleteBtn.title = 'Удалить тему';
    deleteBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
    deleteBtn.addEventListener('click', () => deleteTopic(topic));
    actions.appendChild(deleteBtn);

    item.appendChild(info);
    item.appendChild(badges);
    item.appendChild(actions);
    list.appendChild(item);
  });

  updateLiveTimers();
  startTimers();
}

// ---------- Живые таймеры ----------
function updateLiveTimers() {
  document.querySelectorAll('.live-timer').forEach((el) => {
    const endsAt = parseInt(el.dataset.endsat, 10);
    if (!endsAt) return;
    const remaining = endsAt - Date.now();
    el.textContent = remaining > 0 ? formatRemaining(remaining) : 'время вышло';
    el.classList.toggle('expired', remaining <= 0);
  });
}

function startTimers() {
  if (timersInterval) return;
  timersInterval = setInterval(updateLiveTimers, 1000);
}

// ---------- Продление ----------
function openExtendModal(topic) {
  extendTopic = topic;
  $('extend-question').textContent = topic.question;

  const endsAt = getEndsAtMillis(topic);
  const status = topicStatus(topic);

  if (endsAt) {
    const remaining = endsAt - Date.now();
    $('extend-current').textContent =
      `Текущий срок: до ${formatDateTime(new Date(endsAt))}` +
      (remaining > 0 ? ` · осталось ${formatRemaining(remaining)}` : ' · срок истёк');
  } else {
    $('extend-current').textContent = 'Сейчас голосование бессрочно.';
  }

  if (status.label === 'Завершена' || status.label === 'Активна') {
    $('extend-current').textContent += ` · статус: ${status.label}`;
  }

  // По умолчанию — дата окончания = текущий срок (или сейчас, если истёк/бессрочно)
  const base = endsAt && endsAt > Date.now() ? new Date(endsAt) : new Date();
  $('extend-datetime').value = toDatetimeLocal(new Date(base.getTime() + 24 * 3600 * 1000));

  document.querySelectorAll('[data-extend-hours]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.extendHours === '24');
  });

  $('extend-modal').classList.remove('hidden');
}

function closeExtendModal() {
  extendTopic = null;
  $('extend-modal').classList.add('hidden');
}

async function extendTopicTo(newEndsAt) {
  if (!extendTopic) return;
  const topicId = extendTopic.id;

  const btn = $('extend-confirm');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Продлеваем…';

  try {
    const updates = { endsAt: newEndsAt };
    // Если тема была закрыта — возвращаем её в активные
    if (!extendTopic.active) updates.active = true;
    await updateDoc(doc(db, 'topics', topicId), updates);

    toast('Срок продлён', 'success');
    closeExtendModal();
    await loadTopics();
    if (selectedTopicId === topicId) await showResults(topicId);
  } catch (err) {
    console.error(err);
    toast('Не удалось продлить: ' + err.code, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i> Продлить';
  }
}

// ---------- Управление темой ----------
async function toggleTopic(topic) {
  if (busy) return;
  busy = true;

  try {
    if (topic.active) {
      await updateDoc(doc(db, 'topics', topic.id), {
        active: false,
        closedAt: serverTimestamp()
      });
      toast('Тема закрыта');
    } else {
      await updateDoc(doc(db, 'topics', topic.id), { active: true, closedAt: null });
      toast('Тема запущена', 'success');
    }
    await loadTopics();
  } catch (err) {
    console.error(err);
    toast('Не удалось обновить тему: ' + err.code, 'error');
  } finally {
    busy = false;
  }
}

async function deleteTopic(topic) {
  if (!confirm(`Удалить тему «${topic.question}»?\nВместе с ней будут удалены все голоса, ники и обоснования.`)) return;

  try {
    // Сначала голоса, участники и обоснования темы, затем саму тему
    const votesSnap = await getDocs(query(collection(db, 'votes'), where('topicId', '==', topic.id)));
    const partsSnap = await getDocs(query(collection(db, 'participants'), where('topicId', '==', topic.id)));
    const ratSnap = await getDocs(query(collection(db, 'anonymous_rationales'), where('topicId', '==', topic.id)));

    const batch = writeBatch(db);
    votesSnap.forEach((d) => batch.delete(d.ref));
    partsSnap.forEach((d) => batch.delete(d.ref));
    ratSnap.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'topics', topic.id));
    await batch.commit();

    if (selectedTopicId === topic.id) {
      selectedTopicId = null;
      $('results-card').classList.add('hidden');
    }
    toast('Тема удалена');
    await loadTopics();
  } catch (err) {
    console.error(err);
    toast('Не удалось удалить: ' + err.code, 'error');
  }
}

// ---------- Результаты ----------
async function showResults(topicId) {
  selectedTopicId = topicId;
  const topic = topics.find((t) => t.id === topicId);
  if (!topic) return;

  $('results-card').classList.remove('hidden');
  $('results-question').textContent = topic.question;

  const descEl = $('results-description');
  const safeDesc = sanitizeHtml(topic.description || '');
  if (safeDesc) {
    descEl.innerHTML = safeDesc;
    descEl.classList.remove('hidden');
  } else {
    descEl.innerHTML = '';
    descEl.classList.add('hidden');
  }

  $('results-total').textContent = 'Загружаем голоса…';
  $('results-deadline').textContent = '';

  try {
    const snap = await getDocs(query(collection(db, 'votes'), where('topicId', '==', topicId)));
    const votes = [];
    snap.forEach((d) => votes.push(d.data()));
    votes.sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));

    let participants = [];
    let anonRationales = [];
    if (topic.anonymous === true) {
      const pSnap = await getDocs(query(collection(db, 'participants'), where('topicId', '==', topicId)));
      pSnap.forEach((d) => participants.push(d.data()));
      participants.sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));

      const rSnap = await getDocs(query(collection(db, 'anonymous_rationales'), where('topicId', '==', topicId)));
      rSnap.forEach((d) => anonRationales.push(d.data()));
      anonRationales.sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));
    }

    renderResults(topic, votes, participants, anonRationales);
  } catch (err) {
    console.error(err);
    $('results-total').textContent = 'Не удалось загрузить результаты';
  }

  $('results-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderResults(topic, votes, participants = [], anonRationales = []) {
  const total = votes.length;
  const counts = topic.options.map(() => 0);
  votes.forEach((v) => {
    if (counts[v.optionIndex] !== undefined) counts[v.optionIndex]++;
  });

  $('results-total').textContent = `Всего голосов: ${total}`;

  const endsAt = getEndsAtMillis(topic);
  const deadlineEl = $('results-deadline');
  if (endsAt) {
    const remaining = endsAt - Date.now();
    deadlineEl.innerHTML = `<i class="fa-regular fa-clock"></i> До ${formatDateTime(new Date(endsAt))}` +
      (remaining > 0 ? ` · осталось ${formatRemaining(remaining)}` : ' · срок истёк');
  } else {
    deadlineEl.innerHTML = '<i class="fa-regular fa-clock"></i> Бессрочное голосование';
  }

  const bars = $('results-bars');
  bars.innerHTML = '';

  topic.options.forEach((label, index) => {
    const count = counts[index];
    const percent = total > 0 ? Math.round((count / total) * 100) : 0;

    const row = document.createElement('div');
    row.className = 'result-row';
    row.innerHTML = `
      <div class="result-head">
        <span class="result-label"></span>
        <span class="result-count">${count} · ${percent}%</span>
      </div>
      <div class="result-bar"><div class="result-bar-fill"></div></div>
    `;
    row.querySelector('.result-label').textContent = label;
    bars.appendChild(row);

    // Анимация заполнения после вставки в DOM
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        row.querySelector('.result-bar-fill').style.width = `${percent}%`;
      });
    });
  });

  const votesList = $('votes-list');
  votesList.innerHTML = '';

  // Анонимное голосование: показываем ники проголосовавших,
  // статистику по вариантам и обоснования (без привязки к нику)
  if (topic.anonymous === true) {
    $('votes-summary-title').textContent = 'Кто проголосовал (выбор скрыт)';

    if (participants.length === 0) {
      votesList.innerHTML = '<p class="state-text" style="font-size: 13px;">Никто не голосовал.</p>';
    } else {
      const list = document.createElement('div');
      list.className = 'nick-list';
      participants.forEach((p) => {
        const chip = document.createElement('span');
        chip.className = 'nick-chip';
        chip.textContent = p.nickname;
        list.appendChild(chip);
      });
      votesList.appendChild(list);

      const note = document.createElement('p');
      note.className = 'field-hint';
      note.style.marginTop = '12px';
      note.textContent = 'Голосование анонимное: кто за какой вариант проголосовал — не видно никому.';
      votesList.appendChild(note);
    }

    // Анонимные обоснования (без ников — только текст и вариант)
    if (anonRationales.length > 0) {
      const rSection = document.createElement('div');
      rSection.style.marginTop = '20px';

      const rTitle = document.createElement('div');
      rTitle.className = 'card-title';
      rTitle.textContent = `Обоснования (${anonRationales.length})`;
      rSection.appendChild(rTitle);

      anonRationales.forEach((r) => {
        const row = document.createElement('div');
        row.className = 'vote-row';

        const option = document.createElement('div');
        option.className = 'vote-option';
        option.innerHTML = '<i class="fa-solid fa-check"></i> ';
        option.appendChild(document.createTextNode(topic.options[r.optionIndex] ?? '—'));
        row.appendChild(option);

        const rationale = document.createElement('div');
        rationale.className = 'vote-rationale';
        rationale.textContent = r.text;
        row.appendChild(rationale);

        const time = r.createdAt?.toDate?.();
        if (time) {
          const timeEl = document.createElement('div');
          timeEl.className = 'vote-time';
          timeEl.textContent = formatDateTime(time);
          row.appendChild(timeEl);
        }

        rSection.appendChild(row);
      });

      votesList.appendChild(rSection);
    }

    return;
  }

  $('votes-summary-title').textContent = 'Ящик с голосами (ники и обоснования)';

  if (votes.length === 0) {
    votesList.innerHTML = '<p class="state-text" style="font-size: 13px;">Голосов пока нет.</p>';
  } else {
    votes.forEach((vote, i) => {
      const row = document.createElement('div');
      row.className = 'vote-row';

      const head = document.createElement('div');
      head.className = 'vote-head';

      const nickname = document.createElement('span');
      nickname.className = 'vote-nick';
      nickname.textContent = vote.signature || 'Без ника';

      const num = document.createElement('span');
      num.className = 'vote-num';
      num.textContent = `#${i + 1}`;

      head.appendChild(nickname);
      head.appendChild(num);

      const option = document.createElement('div');
      option.className = 'vote-option';
      option.innerHTML = '<i class="fa-solid fa-check"></i> ';
      option.appendChild(document.createTextNode(topic.options[vote.optionIndex] ?? '—'));

      row.appendChild(head);
      row.appendChild(option);

      if (vote.rationale) {
        const rationale = document.createElement('div');
        rationale.className = 'vote-rationale';
        rationale.textContent = vote.rationale;
        row.appendChild(rationale);
      }

      const time = vote.createdAt?.toDate?.();
      if (time) {
        const timeEl = document.createElement('div');
        timeEl.className = 'vote-time';
        timeEl.textContent = formatDateTime(time);
        row.appendChild(timeEl);
      }

      votesList.appendChild(row);
    });
  }
}

// ---------- Загрузка панели ----------
async function initPanel(user) {
  $('admin-email').textContent = user.email || '—';
  $('admin-uid').textContent = user.uid;
  resetForm();
  await loadTopics();
}

// ---------- Слушатели ----------
$('login-btn').addEventListener('click', handleLogin);
$('login-password').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleLogin();
});
$('logout-btn').addEventListener('click', () => signOut(auth));
$('add-option-btn').addEventListener('click', () => addOptionInput());
$('create-topic-btn').addEventListener('click', createTopic);
initDescriptionEditor();

document.querySelectorAll('#duration-mode button').forEach((btn) => {
  btn.addEventListener('click', () => setDurationMode(btn.dataset.mode));
});

document.querySelectorAll('.chip[data-hours]').forEach((chip) => {
  chip.addEventListener('click', () => {
    $('new-duration-hours').value = chip.dataset.hours;
    document.querySelectorAll('.chip[data-hours]').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    updateDurationHint();
  });
});

$('new-duration-hours').addEventListener('input', updateDurationHint);
$('new-datetime').addEventListener('change', updateDurationHint);

// Продление: быстрые кнопки — добавляют часы к текущему сроку темы
// (если срок уже истёк или тема бессрочная — отсчёт от текущего момента)
document.querySelectorAll('[data-extend-hours]').forEach((chip) => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('[data-extend-hours]').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');

    const currentEndsAt = getEndsAtMillis(extendTopic);
    const base = currentEndsAt && currentEndsAt > Date.now() ? currentEndsAt : Date.now();
    $('extend-datetime').value = toDatetimeLocal(
      new Date(base + parseInt(chip.dataset.extendHours, 10) * 3600 * 1000)
    );
  });
});

$('extend-confirm').addEventListener('click', () => {
  if (!extendTopic) return;
  const value = $('extend-datetime').value;
  if (!value) return toast('Укажите дату окончания', 'error');

  const date = new Date(value);
  if (isNaN(date.getTime())) return toast('Некорректная дата', 'error');
  if (date.getTime() <= Date.now()) return toast('Дата должна быть в будущем', 'error');

  extendTopicTo(date);
});

$('extend-cancel').addEventListener('click', closeExtendModal);

$('extend-modal').addEventListener('click', (e) => {
  if (e.target === $('extend-modal')) closeExtendModal();
});

$('refresh-btn').addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  try {
    await loadTopics();
    if (selectedTopicId) await showResults(selectedTopicId);
    toast('Обновлено');
  } finally {
    busy = false;
  }
});

// ---------- Авторизация ----------
onAuthStateChanged(auth, async (user) => {
  $('loading').classList.add('hidden');

  if (user) {
    $('login-screen').classList.add('hidden');
    $('panel').classList.remove('hidden');
    try {
      await initPanel(user);
    } catch (err) {
      console.error(err);
      toast('Ошибка загрузки: ' + err.code, 'error');
    }
  } else {
    $('panel').classList.add('hidden');
    $('login-screen').classList.remove('hidden');
    if (timersInterval) {
      clearInterval(timersInterval);
      timersInterval = null;
    }
  }
});