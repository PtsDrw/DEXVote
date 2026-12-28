// ============================================================
// Главный экран: голосование, прошедшие голосования, результаты
// ============================================================

import { firebaseConfig, SIGNATURE_MAX_LENGTH } from './config.js';
import { sanitizeHtml } from './sanitize.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  writeBatch,
  query,
  where,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const RATIONALE_MAX_LENGTH = 200;

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const screens = {
  loading: $('loading'),
  noTopic: $('no-topic'),
  activeList: $('active-list-screen'),
  vote: $('vote-screen'),
  success: $('success-screen'),
  finished: $('finished-screen'),
  error: $('error-screen'),
  pastResults: $('past-results-screen')
};

let currentScreenName = 'loading';
// Контекст экрана результатов: 'past' — прошедшее голосование (список скрываем),
// 'current' — статистика текущего голосования (список прошедших оставляем видимым).
let resultsContext = 'past';

function showScreen(name) {
  Object.values(screens).forEach((el) => el.classList.add('hidden'));
  screens[name].classList.remove('hidden');
  currentScreenName = name;
  updatePastSectionVisibility();
}

function updatePastSectionVisibility() {
  // На экране статистики ТЕКУЩЕГО голосования и списка активных — список прошедших видим
  const hide = (currentScreenName === 'pastResults' && resultsContext !== 'current')
    || ['loading', 'error'].includes(currentScreenName);
  $('past-section').classList.toggle('hidden', hide || pastTopics.length === 0);
}

// ---------- Тост ----------
let toastTimer = null;
function toast(message, type = '') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// ---------- Идентификатор устройства (анонимный) ----------
// Случайный секрет хранится ТОЛЬКО на устройстве.
// Из него детерминированно вычисляются ID:
//   voteId        = sha256(deviceSecret + ':' + topicId)   — один голос с устройства
//   participantId = sha256(deviceSecret + ':p:' + topicId) — одна запись в списке ников
// Для анонимных голосований ID голоса и ID участника не связаны между собой.
const SECRET_KEY = 'dex_device_secret';

function getDeviceSecret() {
  let secret = null;
  try {
    secret = localStorage.getItem(SECRET_KEY);
  } catch { /* localStorage недоступен — пробуем cookie */ }

  if (!secret) {
    const match = document.cookie.match(/(?:^|; )dex_device_secret=([^;]+)/);
    if (match) secret = match[1];
  }

  if (!secret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    secret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  try { localStorage.setItem(SECRET_KEY, secret); } catch {}
  document.cookie = `${SECRET_KEY}=${secret}; max-age=31536000; path=/; SameSite=Lax`;
  return secret;
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

const deviceSecret = getDeviceSecret();

async function computeVoteId(topicId) {
  return sha256Hex(`${deviceSecret}:${topicId}`);
}

async function computeParticipantId(topicId) {
  return sha256Hex(`${deviceSecret}:p:${topicId}`);
}

// ---------- Состояние ----------
let currentTopic = null;
let activeTopics = []; // все активные неистёкшие темы
let pastTopics = [];
let selectedOption = null;
let hasVoted = false;
let timerInterval = null;
let pollInterval = null;
let expiredHandled = false;
let previousScreen = 'noTopic';

// ---------- Время ----------
function getEndsAtMillis(topic) {
  return topic?.endsAt?.toMillis?.() ?? null;
}

function isTopicExpired(topic) {
  const endsAt = getEndsAtMillis(topic);
  return endsAt !== null && endsAt <= Date.now();
}

function formatRemaining(ms) {
  if (ms <= 0) return '00:00:00';
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');

  return days > 0 ? `${days} д ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

function formatDateTime(date) {
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

// ---------- Загрузка тем ----------
async function loadTopics() {
  const snap = await getDocs(collection(db, 'topics'));
  const all = [];
  snap.forEach((d) => all.push({ id: d.id, ...d.data() }));
  all.sort((a, b) => {
    const ta = a.createdAt?.toMillis?.() ?? 0;
    const tb = b.createdAt?.toMillis?.() ?? 0;
    return tb - ta;
  });
  return all;
}

// ---------- Отрисовка голосования ----------
function renderTopic(topic) {
  // Кнопка «Назад» к списку — показываем только если активных тем несколько
  $('vote-back-btn').classList.toggle('hidden', activeTopics.length <= 1);

  $('topic-question').textContent = topic.question;
  $('topic-meta').textContent = `Вариантов ответа: ${topic.options.length}`;

  const isAnon = topic.anonymous === true;

  // Бейдж анонимности
  $('topic-anonymous-badge').classList.toggle('hidden', !isAnon);

  // Описание голосования (санитизированный HTML)
  const descEl = $('topic-description');
  const safeDesc = sanitizeHtml(topic.description || '');
  if (safeDesc) {
    descEl.innerHTML = safeDesc;
    descEl.classList.remove('hidden');
  } else {
    descEl.innerHTML = '';
    descEl.classList.add('hidden');
  }

  // Обоснование: показываем в том числе для анонимных —
  // текст сохраняется отдельно без привязки к нику, видит только админ
  $('rationale-wrap').classList.remove('hidden');

  // Подсказка под ником
  $('nick-hint').textContent = isAnon
    ? 'Ник нужен, чтобы видеть, кто проголосовал. Ваш выбор не видит никто. Обоснование видит только администратор.'
    : 'Ник и ваш выбор будут видны в результатах голосования.';

  const container = $('options');
  container.innerHTML = '';

  const group = document.createElement('div');
  group.className = 'options-group';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Варианты ответа');

  topic.options.forEach((label, index) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'option';
    option.dataset.index = index;
    option.setAttribute('role', 'radio');
    option.setAttribute('aria-checked', 'false');

    option.innerHTML = `
      <span class="checkbox" aria-hidden="true">
        <i class="fa-solid fa-check"></i>
      </span>
      <span class="option-label"></span>
    `;
    option.querySelector('.option-label').textContent = label;

    option.addEventListener('click', (e) => {
      selectOption(index, option);
      spawnRipple(option, e);
    });

    group.appendChild(option);
  });

  container.appendChild(group);
}

function selectOption(index, element) {
  selectedOption = index;
  document.querySelectorAll('.option').forEach((el) => {
    el.classList.remove('selected');
    el.setAttribute('aria-checked', 'false');
  });
  element.classList.add('selected');
  element.setAttribute('aria-checked', 'true');
  updateSubmitState();
}

function spawnRipple(el, event) {
  const rect = el.getBoundingClientRect();
  const ripple = document.createElement('span');
  const size = Math.max(rect.width, rect.height);
  ripple.className = 'ripple';
  ripple.style.width = ripple.style.height = `${size}px`;
  ripple.style.left = `${(event.clientX ?? rect.left + rect.width / 2) - rect.left - size / 2}px`;
  ripple.style.top = `${(event.clientY ?? rect.top + rect.height / 2) - rect.top - size / 2}px`;
  el.appendChild(ripple);
  ripple.addEventListener('animationend', () => ripple.remove());
}

function updateSubmitState() {
  const signature = $('signature').value.trim();
  $('submit-btn').disabled = selectedOption === null || signature.length === 0;
}

// ---------- Таймер ----------
function updateTimer() {
  if (!currentTopic) return;
  const timerEl = $('timer');
  const endsAt = getEndsAtMillis(currentTopic);

  if (endsAt === null) {
    timerEl.classList.add('hidden');
    return;
  }

  timerEl.classList.remove('hidden');
  const remaining = endsAt - Date.now();

  if (remaining <= 0) {
    $('timer-text').textContent = 'Время вышло';
    timerEl.classList.add('expired');
    handleExpired();
    return;
  }

  timerEl.classList.remove('expired');
  $('timer-text').textContent = `До окончания: ${formatRemaining(remaining)}`;
}

function startTimer() {
  stopTimer();
  updateTimer();
  timerInterval = setInterval(updateTimer, 1000);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

// ---------- Завершение голосования ----------
function showFinished() {
  stopTimer();
  const topic = currentTopic;
  const endsAt = getEndsAtMillis(topic);
  $('finished-text').innerHTML = '';

  const question = document.createElement('span');
  question.style.fontWeight = '700';
  question.style.color = 'var(--text)';
  question.textContent = topic.question;

  const text = document.createElement('span');
  text.innerHTML = `<br>${endsAt ? 'Срок голосования истёк ' + formatDateTime(new Date(endsAt)) : ''}`;

  $('finished-text').appendChild(question);
  $('finished-text').appendChild(text);

  showScreen('finished');
  startPolling();
}

function startPolling() {
  if (pollInterval) return;
  // Периодически проверяем: вдруг админ продлил голосование
  pollInterval = setInterval(async () => {
    try {
      const all = await loadTopics();
      const now = Date.now();
      const fresh = all.find((t) => t.active === true && !isTopicExpired(t));
      if (!fresh || fresh.id !== currentTopic?.id) return;
      currentTopic = fresh;
      stopPolling();
      await renderVotingState(fresh);
    } catch { /* тихо игнорируем сетевые сбои */ }
  }, 10000);
}

function stopPolling() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

function handleExpired() {
  if (expiredHandled || hasVoted) return;
  expiredHandled = true;
  showFinished();
}

// ---------- Отправка голоса ----------
async function submitVote() {
  const btn = $('submit-btn');
  const signature = $('signature').value.trim();
  const rationale = $('rationale').value.trim();
  const isAnon = currentTopic.anonymous === true;

  if (selectedOption === null) return toast('Выберите вариант ответа', 'error');
  if (!signature) return toast('Введите ник', 'error');

  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Отправляем…';

  try {
    const voteId = await computeVoteId(currentTopic.id);

    // Проверка на дубль до отправки
    const existing = await getDoc(doc(db, 'votes', voteId));
    if (existing.exists()) {
      hasVoted = true;
      await showCurrentResults(currentTopic);
      return;
    }

    if (isAnon) {
      // Анонимно: голос без ника, ник — отдельным документом со своим ID
      const participantId = await computeParticipantId(currentTopic.id);
      const batch = writeBatch(db);

      batch.set(doc(db, 'votes', voteId), {
        voteId,
        topicId: currentTopic.id,
        optionIndex: selectedOption,
        deviceSecret,
        createdAt: serverTimestamp()
      });
      batch.set(doc(db, 'participants', participantId), {
        topicId: currentTopic.id,
        nickname: signature,
        createdAt: serverTimestamp()
      });

      // Анонимное обоснование — в отдельную коллекцию без привязки к нику.
      // ID = voteId (связь с голосом есть, но без ника — только админ видит).
      if (rationale) {
        batch.set(doc(db, 'anonymous_rationales', voteId), {
          topicId: currentTopic.id,
          optionIndex: selectedOption,
          text: rationale,
          createdAt: serverTimestamp()
        });
      }

      await batch.commit();
    } else {
      const vote = {
        voteId,
        topicId: currentTopic.id,
        optionIndex: selectedOption,
        signature,
        deviceSecret,
        createdAt: serverTimestamp()
      };
      if (rationale) vote.rationale = rationale;

      await setDoc(doc(db, 'votes', voteId), vote);
    }

    hasVoted = true;
    stopTimer();
    stopPolling();
    showScreen('success');
  } catch (err) {
    console.error(err);

    // permission-denied может означать и дубль голоса, и отказ правил —
    // проверяем, существует ли уже документ голоса
    if (err.code === 'permission-denied' || err.code === 'already-exists') {
      try {
        const voteId = await computeVoteId(currentTopic.id);
        const check = await getDoc(doc(db, 'votes', voteId));
        if (check.exists()) {
          hasVoted = true;
          await showCurrentResults(currentTopic);
          return;
        }
      } catch { /* не удалось проверить — покажем общую ошибку */ }
    }

    showScreen('error');
    $('error-text').textContent = 'Не удалось отправить голос. Проверьте подключение к интернету и попробуйте ещё раз.';
  } finally {
    btn.innerHTML = '<i class="fa-solid fa-check-to-slot"></i> Опустить в ящик для голосов';
    updateSubmitState();
  }
}

// ---------- Отрисовка состояния голосования ----------
async function renderVotingState(topic) {
  const voteId = await computeVoteId(topic.id);
  const existing = await getDoc(doc(db, 'votes', voteId));
  if (existing.exists()) {
    hasVoted = true;
    // Показываем статистику по текущему голосованию вместо заглушки
    await showCurrentResults(topic);
    return;
  }

  if (isTopicExpired(topic)) {
    showFinished();
    return;
  }

  expiredHandled = false;
  renderTopic(topic);
  showScreen('vote');
  startTimer();
}

// ---------- Прошедшие голосования ----------
function renderPastList() {
  const list = $('past-list');
  list.innerHTML = '';

  pastTopics.forEach((topic) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'past-item';

    const info = document.createElement('div');
    info.className = 'past-info';

    const name = document.createElement('div');
    name.className = 'past-name';
    name.textContent = topic.question;

    const meta = document.createElement('div');
    meta.className = 'past-meta';

    const endsAt = getEndsAtMillis(topic);
    const parts = [`${topic.options.length} вар.`];
    if (endsAt) parts.push(`до ${formatDateTime(new Date(endsAt))}`);
    if (topic.anonymous === true) parts.push('анонимное');
    meta.textContent = parts.join(' · ');

    info.appendChild(name);
    info.appendChild(meta);

    const arrow = document.createElement('i');
    arrow.className = 'fa-solid fa-chevron-right past-arrow';

    item.appendChild(info);
    item.appendChild(arrow);

    item.addEventListener('click', () => openPastResults(topic));
    list.appendChild(item);
  });
}

async function openPastResults(topic) {
  if (currentScreenName !== 'pastResults') previousScreen = currentScreenName;

  resultsContext = 'past';
  $('past-back-btn').classList.remove('hidden');
  $('past-results-heading').textContent = 'Прошедшее голосование';
  $('past-question').textContent = topic.question;

  const descEl = $('past-description');
  const safeDesc = sanitizeHtml(topic.description || '');
  if (safeDesc) {
    descEl.innerHTML = safeDesc;
    descEl.classList.remove('hidden');
  } else {
    descEl.innerHTML = '';
    descEl.classList.add('hidden');
  }

  const endsAt = getEndsAtMillis(topic);
  const metaParts = [];
  if (endsAt) metaParts.push(`Завершено ${formatDateTime(new Date(endsAt))}`);
  else metaParts.push('Закрыто администратором');
  $('past-meta').textContent = metaParts.join(' · ');

  $('past-anonymous-badge').classList.toggle('hidden', topic.anonymous !== true);

  $('past-total').textContent = 'Загружаем результаты…';
  $('past-bars').innerHTML = '';
  $('past-voters').innerHTML = '';

  showScreen('pastResults');

  try {
    const votesSnap = await getDocs(query(collection(db, 'votes'), where('topicId', '==', topic.id)));
    const votes = [];
    votesSnap.forEach((d) => votes.push(d.data()));

    renderPastResults(topic, votes);
  } catch (err) {
    console.error(err);
    $('past-total').textContent = 'Не удалось загрузить результаты';
  }
}

// ---------- Статистика по ТЕКУЩЕЙ теме (для уже проголосовавших) ----------
// Показывает результаты активного голосования тем, кто уже отдал голос.
// Свой выбор и ники других участников не раскрываются — только общая статистика.
async function showCurrentResults(topic) {
  // Показываем кнопку «Назад», если активных тем несколько
  resultsContext = 'current';
  $('past-back-btn').classList.toggle('hidden', activeTopics.length <= 1);
  $('past-results-heading').textContent = 'Текущее голосование';
  $('past-question').textContent = topic.question;

  const descEl = $('past-description');
  const safeDesc = sanitizeHtml(topic.description || '');
  if (safeDesc) {
    descEl.innerHTML = safeDesc;
    descEl.classList.remove('hidden');
  } else {
    descEl.innerHTML = '';
    descEl.classList.add('hidden');
  }

  const endsAt = getEndsAtMillis(topic);
  const remaining = endsAt !== null ? endsAt - Date.now() : null;
  let meta = 'Голосование ещё идёт';
  if (endsAt) {
    meta = `До окончания: ${formatDateTime(new Date(endsAt))}`;
    if (remaining !== null && remaining > 0) meta += ` · осталось ${formatRemaining(remaining)}`;
  } else {
    meta = 'Бессрочное голосование';
  }
  $('past-meta').textContent = meta;

  $('past-anonymous-badge').classList.toggle('hidden', topic.anonymous !== true);

  $('past-total').textContent = 'Загружаем результаты…';
  $('past-bars').innerHTML = '';
  $('past-voters').innerHTML = '';

  showScreen('pastResults');

  try {
    const votesSnap = await getDocs(query(collection(db, 'votes'), where('topicId', '==', topic.id)));
    const votes = [];
    votesSnap.forEach((d) => votes.push(d.data()));

    // Для активной темы блок «как голосовали» не показываем даже в открытых
    // голосованиях: пусть пользователь видит только статистику по вариантам.
    renderPastResults(topic, votes, { hideVoters: true });
  } catch (err) {
    console.error(err);
    $('past-total').textContent = 'Не удалось загрузить результаты';
  }
}

function renderPastResults(topic, votes, options = {}) {
  const total = votes.length;
  const counts = topic.options.map(() => 0);
  votes.forEach((v) => {
    if (counts[v.optionIndex] !== undefined) counts[v.optionIndex]++;
  });

  $('past-total').textContent = `Всего голосов: ${total}`;

  const bars = $('past-bars');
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

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        row.querySelector('.result-bar-fill').style.width = `${percent}%`;
      });
    });
  });

  // Блок «как голосовали» показываем только для открытых голосований.
  // В анонимных голосованиях ники участников видит только администратор
  // в панели — обычному пользователю показывается лишь статистика по вариантам.
  // Для активной темы (статистика по текущему голосованию) блок скрываем всегда.
  const votersCard = $('past-voters-card');
  if (topic.anonymous === true || options.hideVoters === true) {
    votersCard.classList.add('hidden');
    return;
  }

  const votersTitle = $('past-voters-title');
  const voters = $('past-voters');
  votersTitle.textContent = 'Как голосовали';
  voters.innerHTML = '';

  if (votes.length === 0) {
    voters.innerHTML = '<p class="state-text" style="font-size: 13px;">Голосов пока нет.</p>';
  } else {
    votes.sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));
    votes.forEach((vote, i) => {
      const row = document.createElement('div');
      row.className = 'vote-row';

      const head = document.createElement('div');
      head.className = 'vote-head';

      const nick = document.createElement('span');
      nick.className = 'vote-nick';
      nick.textContent = vote.signature || 'Без ника';

      const num = document.createElement('span');
      num.className = 'vote-num';
      num.textContent = `#${i + 1}`;

      head.appendChild(nick);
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

      voters.appendChild(row);
    });
  }

  votersCard.classList.remove('hidden');
}

// ---------- Список активных голосований ----------
function renderActiveList() {
  const list = $('active-list');
  list.innerHTML = '';

  activeTopics.forEach((topic) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'past-item';

    const info = document.createElement('div');
    info.className = 'past-info';

    const name = document.createElement('div');
    name.className = 'past-name';
    name.textContent = topic.question;

    const meta = document.createElement('div');
    meta.className = 'past-meta';

    const parts = [`${topic.options.length} вар.`];
    const endsAt = getEndsAtMillis(topic);
    if (endsAt) {
      const remaining = endsAt - Date.now();
      parts.push(remaining > 0 ? `осталось ${formatRemaining(remaining)}` : 'время вышло');
    } else {
      parts.push('бессрочно');
    }
    if (topic.anonymous === true) parts.push('анонимное');
    meta.textContent = parts.join(' · ');

    info.appendChild(name);
    info.appendChild(meta);

    const arrow = document.createElement('i');
    arrow.className = 'fa-solid fa-chevron-right past-arrow';

    item.appendChild(info);
    item.appendChild(arrow);

    item.addEventListener('click', () => openTopic(topic));
    list.appendChild(item);
  });
}

async function openTopic(topic) {
  currentTopic = topic;
  selectedOption = null;
  hasVoted = false;
  expiredHandled = false;
  await renderVotingState(topic);
}

// ---------- Инициализация ----------
async function init() {
  $('signature').maxLength = SIGNATURE_MAX_LENGTH;
  $('signature-count').textContent = '0';
  $('rationale').maxLength = RATIONALE_MAX_LENGTH;
  $('rationale-count').textContent = '0';

  $('signature').addEventListener('input', (e) => {
    $('signature-count').textContent = e.target.value.length;
    updateSubmitState();
  });

  $('rationale').addEventListener('input', (e) => {
    $('rationale-count').textContent = e.target.value.length;
  });

  $('submit-btn').addEventListener('click', submitVote);

  // Кнопка «Назад» из формы голосования → список активных (если их несколько)
  $('vote-back-btn').addEventListener('click', () => {
    if (activeTopics.length > 1) {
      renderActiveList();
      showScreen('activeList');
    } else {
      showScreen(previousScreen);
    }
  });

  $('past-back-btn').addEventListener('click', async () => {
    // Если активных тем несколько — возвращаемся к списку
    if (activeTopics.length > 1) {
      renderActiveList();
      showScreen('activeList');
      return;
    }
    // Если пользователь уже проголосовал в активной теме — возвращаемся
    // к её статистике, а не к списку/заглушке.
    if (hasVoted && currentTopic) {
      await showCurrentResults(currentTopic);
      return;
    }
    showScreen(previousScreen);
  });

  try {
    const all = await loadTopics();

    // Активные (не истёкшие) — для голосования, остальные — в прошедшие
    activeTopics = all.filter((t) => t.active === true && !isTopicExpired(t));
    pastTopics = all.filter((t) => !(t.active === true && !isTopicExpired(t)));

    renderPastList();
    updatePastSectionVisibility();

    if (activeTopics.length === 0) {
      showScreen('noTopic');
      return;
    }

    if (activeTopics.length === 1) {
      // Одна тема — показываем сразу
      currentTopic = activeTopics[0];
      await renderVotingState(currentTopic);
    } else {
      // Несколько активных — показываем список
      renderActiveList();
      showScreen('activeList');
    }
  } catch (err) {
    console.error(err);
    showScreen('error');
    $('error-text').textContent =
      'Не удалось загрузить голосования. Проверьте настройки Firebase в js/config.js.';
  }
}

init();