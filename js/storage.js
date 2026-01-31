// storage.js - Firebase Firestore-backed data layer
import { uuid, nowISO, sha256, hoursAgo } from "./utils.js";
import { 
  db, 
  collection, 
  doc, 
  getDoc, 
  getDocs, 
  setDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  where, 
  orderBy,
  onSnapshot,
  writeBatch
} from "../firebaseConfig.js";

// Collection references
const SETTINGS_DOC = "app_settings";
const MENU_COLLECTION = "menu";
const ORDERS_COLLECTION = "orders";
const STUDENTS_COLLECTION = "students";

// Default menu items
const DEFAULT_MENU = [
  { name: "Samosa", price: 20, imageUrl: "", available: true },
  { name: "Tea", price: 12, imageUrl: "", available: true },
  { name: "Veg Puff", price: 25, imageUrl: "", available: true },
  { name: "Coffee", price: 18, imageUrl: "", available: true },
];

// Cache for real-time data
let menuCache = [];
let ordersCache = [];
let settingsCache = null;
let studentsCache = {};

// Event dispatcher for UI updates
function dispatchUpdate() {
  window.dispatchEvent(new CustomEvent("cms:storage-updated"));
}

// Initialize Firestore and set up real-time listeners
export async function ensureInit() {
  try {
    // Initialize settings if not exists
    const settingsRef = doc(db, "settings", SETTINGS_DOC);
    const settingsSnap = await getDoc(settingsRef);
    
    if (!settingsSnap.exists()) {
      const defaultHash = await sha256("admin123");
      await setDoc(settingsRef, {
        adminPasswordHash: defaultHash,
        cancelThreshold24h: 3,
        createdAt: nowISO(),
        updatedAt: nowISO()
      });
    }
    settingsCache = (await getDoc(settingsRef)).data();

    // Initialize default menu if empty
    const menuSnap = await getDocs(collection(db, MENU_COLLECTION));
    if (menuSnap.empty) {
      const batch = writeBatch(db);
      for (const item of DEFAULT_MENU) {
        const id = uuid();
        const menuRef = doc(db, MENU_COLLECTION, id);
        batch.set(menuRef, {
          ...item,
          id,
          createdAt: nowISO(),
          updatedAt: nowISO()
        });
      }
      await batch.commit();
    }

    // Set up real-time listeners
    setupRealtimeListeners();
    
    return true;
  } catch (error) {
    console.error("Error initializing Firestore:", error);
    throw error;
  }
}

// Set up real-time listeners for all collections
function setupRealtimeListeners() {
  // Menu listener
  onSnapshot(collection(db, MENU_COLLECTION), (snapshot) => {
    menuCache = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    dispatchUpdate();
  });

  // Orders listener
  onSnapshot(collection(db, ORDERS_COLLECTION), (snapshot) => {
    ordersCache = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    ordersCache.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    dispatchUpdate();
  });

  // Settings listener
  onSnapshot(doc(db, "settings", SETTINGS_DOC), (snapshot) => {
    if (snapshot.exists()) {
      settingsCache = snapshot.data();
      dispatchUpdate();
    }
  });

  // Students listener
  onSnapshot(collection(db, STUDENTS_COLLECTION), (snapshot) => {
    studentsCache = {};
    snapshot.docs.forEach(doc => {
      studentsCache[doc.id] = doc.data();
    });
    dispatchUpdate();
  });
}

// Export data as JSON
export async function exportData() {
  const menu = listMenu();
  const orders = listOrders();
  const settings = getSettings();
  
  // Get all students
  const studentsSnap = await getDocs(collection(db, STUDENTS_COLLECTION));
  const students = {};
  studentsSnap.docs.forEach(docSnap => {
    students[docSnap.id] = docSnap.data();
  });

  return JSON.stringify({ settings, menu, orders, students }, null, 2);
}

// Import data from JSON
export async function importDataFromJSON(json) {
  const parsed = JSON.parse(json);
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid data");

  const batch = writeBatch(db);

  // Import settings
  if (parsed.settings) {
    const settingsRef = doc(db, "settings", SETTINGS_DOC);
    batch.set(settingsRef, { ...parsed.settings, updatedAt: nowISO() });
  }

  await batch.commit();

  // Delete existing menu and import new (separate batch due to limits)
  const existingMenu = await getDocs(collection(db, MENU_COLLECTION));
  const menuBatch = writeBatch(db);
  existingMenu.docs.forEach(docSnap => menuBatch.delete(docSnap.ref));
  
  if (parsed.menu) {
    for (const item of parsed.menu) {
      const menuRef = doc(db, MENU_COLLECTION, item.id || uuid());
      menuBatch.set(menuRef, { ...item, updatedAt: nowISO() });
    }
  }
  await menuBatch.commit();

  // Delete existing orders and import new
  const existingOrders = await getDocs(collection(db, ORDERS_COLLECTION));
  const ordersBatch = writeBatch(db);
  existingOrders.docs.forEach(docSnap => ordersBatch.delete(docSnap.ref));
  
  if (parsed.orders) {
    for (const order of parsed.orders) {
      const orderRef = doc(db, ORDERS_COLLECTION, order.id || uuid());
      ordersBatch.set(orderRef, { ...order, updatedAt: nowISO() });
    }
  }
  await ordersBatch.commit();

  // Delete existing students and import new
  const existingStudents = await getDocs(collection(db, STUDENTS_COLLECTION));
  const studentsBatch = writeBatch(db);
  existingStudents.docs.forEach(docSnap => studentsBatch.delete(docSnap.ref));
  
  if (parsed.students) {
    for (const [pid, data] of Object.entries(parsed.students)) {
      const studentRef = doc(db, STUDENTS_COLLECTION, pid);
      studentsBatch.set(studentRef, { ...data, updatedAt: nowISO() });
    }
  }
  await studentsBatch.commit();

  dispatchUpdate();
}

// Factory reset - delete all data
export async function factoryReset() {
  // Delete all menu items
  const menuSnap = await getDocs(collection(db, MENU_COLLECTION));
  const menuBatch = writeBatch(db);
  menuSnap.docs.forEach(docSnap => menuBatch.delete(docSnap.ref));
  await menuBatch.commit();

  // Delete all orders
  const ordersSnap = await getDocs(collection(db, ORDERS_COLLECTION));
  const ordersBatch = writeBatch(db);
  ordersSnap.docs.forEach(docSnap => ordersBatch.delete(docSnap.ref));
  await ordersBatch.commit();

  // Delete all students
  const studentsSnap = await getDocs(collection(db, STUDENTS_COLLECTION));
  const studentsBatch = writeBatch(db);
  studentsSnap.docs.forEach(docSnap => studentsBatch.delete(docSnap.ref));
  await studentsBatch.commit();

  // Reset settings
  const defaultHash = await sha256("admin123");
  const settingsRef = doc(db, "settings", SETTINGS_DOC);
  await setDoc(settingsRef, {
    adminPasswordHash: defaultHash,
    cancelThreshold24h: 3,
    createdAt: nowISO(),
    updatedAt: nowISO()
  });
  
  // Re-add default menu
  const defaultMenuBatch = writeBatch(db);
  for (const item of DEFAULT_MENU) {
    const id = uuid();
    const menuRef = doc(db, MENU_COLLECTION, id);
    defaultMenuBatch.set(menuRef, {
      ...item,
      id,
      createdAt: nowISO(),
      updatedAt: nowISO()
    });
  }
  await defaultMenuBatch.commit();

  dispatchUpdate();
}

// ============ Settings ============
export function getSettings() {
  return settingsCache || { adminPasswordHash: "", cancelThreshold24h: 3 };
}

export async function setAdminPassword(newPassword) {
  const hash = await sha256(newPassword);
  const settingsRef = doc(db, "settings", SETTINGS_DOC);
  await updateDoc(settingsRef, { 
    adminPasswordHash: hash,
    updatedAt: nowISO()
  });
}

export function getCancelThreshold() {
  return settingsCache?.cancelThreshold24h ?? 3;
}

export async function setCancelThreshold(n) {
  const value = Math.max(1, Math.min(10, Number(n) || 3));
  const settingsRef = doc(db, "settings", SETTINGS_DOC);
  await updateDoc(settingsRef, { 
    cancelThreshold24h: value,
    updatedAt: nowISO()
  });
}

// ============ Auth ============
export async function checkAdminPassword(pass) {
  const hash = await sha256(pass);
  
  // If cache is empty, fetch directly from Firestore
  if (!settingsCache || !settingsCache.adminPasswordHash) {
    const settingsRef = doc(db, "settings", SETTINGS_DOC);
    const settingsSnap = await getDoc(settingsRef);
    if (settingsSnap.exists()) {
      settingsCache = settingsSnap.data();
    }
  }
  
  return hash === settingsCache?.adminPasswordHash;
}

// ============ Menu ============
export function listMenu() {
  return menuCache;
}

export function getMenuItem(id) {
  return menuCache.find(m => m.id === id);
}

export async function upsertMenuItem(item) {
  const id = item.id || uuid();
  const menuRef = doc(db, MENU_COLLECTION, id);
  const existingSnap = await getDoc(menuRef);
  
  if (existingSnap.exists()) {
    await updateDoc(menuRef, {
      ...item,
      updatedAt: nowISO()
    });
  } else {
    await setDoc(menuRef, {
      ...item,
      id,
      createdAt: nowISO(),
      updatedAt: nowISO()
    });
  }
}

export async function updateMenuAvailability(id, available) {
  const menuRef = doc(db, MENU_COLLECTION, id);
  await updateDoc(menuRef, {
    available: !!available,
    updatedAt: nowISO()
  });
}

export async function deleteMenuItem(id) {
  const menuRef = doc(db, MENU_COLLECTION, id);
  await deleteDoc(menuRef);
}

// ============ Students ============
export function getStudent(pid) {
  const key = String(pid || "").trim().toUpperCase();
  const s = studentsCache[key];
  if (!s) return null;
  return { pid: key, ...s };
}

export async function ensureStudent(pid) {
  const key = String(pid || "").trim().toUpperCase();
  if (!studentsCache[key]) {
    const studentRef = doc(db, STUDENTS_COLLECTION, key);
    await setDoc(studentRef, {
      blocked: false,
      cancellations: [],
      createdAt: nowISO(),
      updatedAt: nowISO(),
      blockReason: ""
    });
  }
  return getStudent(key);
}

export async function setStudentBlocked(pid, blocked, reason = "") {
  const key = String(pid || "").trim().toUpperCase();
  const studentRef = doc(db, STUDENTS_COLLECTION, key);
  const studentSnap = await getDoc(studentRef);
  
  if (!studentSnap.exists()) {
    await setDoc(studentRef, {
      blocked: !!blocked,
      cancellations: [],
      createdAt: nowISO(),
      updatedAt: nowISO(),
      blockReason: blocked ? (reason || "Blocked by admin") : ""
    });
  } else {
    await updateDoc(studentRef, {
      blocked: !!blocked,
      blockReason: blocked ? (reason || "Blocked by admin") : "",
      updatedAt: nowISO()
    });
  }
  return getStudent(key);
}

export async function recordCancellation(pid) {
  const key = String(pid || "").trim().toUpperCase();
  const studentRef = doc(db, STUDENTS_COLLECTION, key);
  const studentSnap = await getDoc(studentRef);
  
  if (!studentSnap.exists()) {
    await setDoc(studentRef, {
      blocked: false,
      cancellations: [nowISO()],
      createdAt: nowISO(),
      updatedAt: nowISO(),
      blockReason: ""
    });
  } else {
    const data = studentSnap.data();
    const cancellations = data.cancellations || [];
    cancellations.push(nowISO());
    await updateDoc(studentRef, {
      cancellations,
      updatedAt: nowISO()
    });
  }
}

export function getRecentCancellationCount(pid, hours = 24) {
  const key = String(pid || "").trim().toUpperCase();
  const s = studentsCache[key];
  if (!s) return 0;
  const since = hoursAgo(hours);
  return (s.cancellations || []).filter(ts => new Date(ts) > since).length;
}

// ============ Orders ============
export function listOrders() {
  return ordersCache;
}

export function listOrdersByPid(pid) {
  const key = String(pid || "").trim().toUpperCase();
  return ordersCache
    .filter(o => o.pid === key)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

export function getOrderById(id) {
  return ordersCache.find(o => o.id === id);
}

export function getOrderByPaymentCode(code) {
  const c = String(code || "").trim().toUpperCase();
  return ordersCache.find(o => (o.paymentCode || "").toUpperCase() === c);
}

export async function createOrder({ pid, items, total }) {
  const id = uuid();
  const order = {
    id,
    pid: String(pid).trim().toUpperCase(),
    items: items.map(it => ({ itemId: it.itemId, name: it.name, qty: it.qty, price: it.price })),
    total,
    status: "PENDING_PAYMENT",
    paymentCode: "",
    createdAt: nowISO(),
    updatedAt: nowISO(),
    verifiedAt: "",
    fulfilledAt: "",
    cancelledAt: ""
  };
  
  const orderRef = doc(db, ORDERS_COLLECTION, id);
  await setDoc(orderRef, order);
  return order;
}

export async function setOrderPaymentCode(orderId, code) {
  const orderRef = doc(db, ORDERS_COLLECTION, orderId);
  await updateDoc(orderRef, {
    paymentCode: String(code).toUpperCase(),
    status: "PAID_UNVERIFIED",
    updatedAt: nowISO()
  });
}

export async function verifyPaymentCode(code) {
  const o = getOrderByPaymentCode(code);
  if (!o) return null;
  
  const orderRef = doc(db, ORDERS_COLLECTION, o.id);
  await updateDoc(orderRef, {
    status: "VERIFIED",
    verifiedAt: nowISO(),
    updatedAt: nowISO()
  });
  
  return { ...o, status: "VERIFIED", verifiedAt: nowISO() };
}

export async function fulfillOrder(orderId) {
  const orderRef = doc(db, ORDERS_COLLECTION, orderId);
  await updateDoc(orderRef, {
    status: "FULFILLED",
    fulfilledAt: nowISO(),
    updatedAt: nowISO()
  });
}

export async function cancelOrder(orderId, by = "student") {
  const o = getOrderById(orderId);
  if (!o || o.status === "FULFILLED" || o.status === "CANCELLED") {
    return o;
  }
  
  const orderRef = doc(db, ORDERS_COLLECTION, orderId);
  await updateDoc(orderRef, {
    status: "CANCELLED",
    cancelledAt: nowISO(),
    updatedAt: nowISO()
  });
  
  return { ...o, status: "CANCELLED", cancelledAt: nowISO() };
}

export async function deleteOrder(orderId) {
  const orderRef = doc(db, ORDERS_COLLECTION, orderId);
  await deleteDoc(orderRef);
}
