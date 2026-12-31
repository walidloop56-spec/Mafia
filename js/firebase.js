import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase,
  ref,
  set,
  get,
  update,
  push,
  remove,
  onValue,
  onDisconnect,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyBMzX3TZaDwocfWR-PsiTinvUtmA1CSHBk",
  authDomain: "mafia-89838.firebaseapp.com",
  databaseURL: "https://mafia-89838-default-rtdb.firebaseio.com",
  projectId: "mafia-89838",
  storageBucket: "mafia-89838.firebasestorage.app",
  messagingSenderId: "1049539718030",
  appId: "1:1049539718030:web:98d69927c108a44d0492df",
  measurementId: "G-WVQB6VG1LJ",
};

const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);

export { ref, set, get, update, push, remove, onValue, onDisconnect, serverTimestamp };

export function generateRoomCode(length = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < length; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export function getOrCreatePlayerId() {
  const key = "mafia_player_id";
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = "p_" + Math.random().toString(36).slice(2, 10) + "_" + Date.now().toString(36);
    sessionStorage.setItem(key, id);
  }
  return id;
}