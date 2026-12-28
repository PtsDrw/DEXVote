// ============================================================
// Конфигурация Firebase
// ------------------------------------------------------------
// 1. Создайте проект на https://console.firebase.google.com
// 2. Добавьте Web-приложение и скопируйте firebaseConfig сюда
// 3. Включите Firestore Database (production mode)
// 4. Включите Authentication → Sign-in method → Email/Password
//    и создайте там пользователя-администратора
// 5. Скопируйте содержимое firestore.rules в Rules-вкладку консоли
//    и подставьте туда UID администратора
// ============================================================

export const firebaseConfig = {
  apiKey: "AIzaSyDbpMgFnQNNAWOww9R3iQjUvlBTUZdg5KU",
  authDomain: "dexvote.firebaseapp.com",
  projectId: "dexvote",
  storageBucket: "dexvote.firebasestorage.app",
  messagingSenderId: "381729555628",
  appId: "1:381729555628:web:6d3e15c3ce2214d2524b09"
};

// Максимальная длина подписи
export const SIGNATURE_MAX_LENGTH = 40;