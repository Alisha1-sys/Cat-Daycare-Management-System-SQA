const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'ccrsms_db.json');

function createInitialState() {
  return {
    users: [
      { id: 'USR-ADMIN', username: 'admin', password: '123', name: 'System Admin', role: 'Admin' },
      { id: 'USR-STAFF', username: 'staff', password: '123', name: 'Resort Staff', role: 'Staff' },
      { id: 'USR-VET', username: 'vet', password: '123', name: 'Dr. Tariq (Vet)', role: 'Veterinarian' }
    ],
    customers: [],
    pendingOtps: {},
    cats: [],
    rooms: [
      { id: 'RM-101', name: 'Sunbeam Suite 101', size: 'Small', comfort: 'Standard', specialReq: 'None', status: 'Available' },
      { id: 'RM-102', name: 'Cozy Corner 102', size: 'Medium', comfort: 'Standard', specialReq: 'None', status: 'Available' },
      { id: 'RM-201', name: 'Quiet Royal Loft 201', size: 'Large', comfort: 'Deluxe', specialReq: 'Quiet zone', status: 'Available' },
      { id: 'RM-202', name: 'Garden Villa 202', size: 'Large', comfort: 'Deluxe', specialReq: 'None', status: 'Available' }
    ],
    slotCapacity: 2,
    bookings: [],
    careSchedules: [],
    staffTasks: [],
    notifications: []
  };
}

function loadDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const initial = createInitialState();
    saveDb(initial);
    return initial;
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function saveDb(state) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function resetDb() {
  const initial = createInitialState();
  saveDb(initial);
  return initial;
}

function computeVaccinationStatus(expiryDateStr) {
  if (!expiryDateStr) return 'Overdue';
  const today = new Date().toISOString().slice(0, 10);
  return expiryDateStr >= today ? 'Up to date' : 'Overdue';
}

function addNotification(state, channel, recipient, message) {
  state.notifications.unshift({
    id: `NTF-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    timestamp: new Date().toISOString(),
    channel,
    recipient,
    message
  });
}

module.exports = { loadDb, saveDb, resetDb, computeVaccinationStatus, addNotification };