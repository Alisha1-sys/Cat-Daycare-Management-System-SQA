const express = require('express');
const path = require('path');
const { loadDb, saveDb, resetDb, computeVaccinationStatus, addNotification } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function attachRole(req, _res, next) {
  req.actor = {
    role: req.header('x-user-role') || null,
    name: req.header('x-user-name') || null
  };
  next();
}

function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.actor.role || !allowedRoles.includes(req.actor.role)) {
      return res.status(403).json({
        error: `Access Denied! Role "${req.actor.role || 'Unauthenticated'}" is restricted from performing this action.`
      });
    }
    next();
  };
}

app.use(attachRole);

function getHydratedState() {
  const state = loadDb();
  let changed = false;

  for (const cat of state.cats) {
    const updatedStatus = computeVaccinationStatus(cat.vaccination?.expiryDate);
    if (cat.vaccination?.status !== updatedStatus) {
      cat.vaccination.status = updatedStatus;
      changed = true;
      if (updatedStatus === 'Overdue') {
        addNotification(
          state,
          'System Alert',
          `Owner (${cat.customerId})`,
          `Vaccination OVERDUE for Cat ${cat.id} (${cat.name}).`
        );
      }
    }
  }

  // TC-09: Automatically flag uncompleted tasks that passed their deadline
  const now = Date.now();
  for (const task of state.staffTasks || []) {
    if (task.status !== 'Completed' && task.deadline && Date.parse(task.deadline) < now && !task.overdue) {
      task.overdue = true;
      task.status = 'Overdue';
      changed = true;
      addNotification(
        state,
        'Missed-Task Alert',
        `Admin & ${task.assignedTo}`,
        `Task "${task.title}" (${task.id}) missed its deadline (${task.deadline})!`
      );
    }
  }

  if (changed) saveDb(state);
  return state;
}

// Numerical size rank (1 = Small, 2 = Medium, 3 = Large) for room assignment matching
function pickBestRoom(state, cat) {
  const available = state.rooms.filter(r => r.status === 'Available');
  const pool = available.length > 0 ? available : state.rooms;
  const sizeRank = { Small: 1, Medium: 2, Large: 3 };
  const catSizeNum = sizeRank[cat.size] || 2;

  const matching = pool.filter(r => {
    const roomSizeNum = Number(r.capacity) || sizeRank[r.size] || 2;
    const comfortOk = cat.comfort !== 'Deluxe' || r.comfort === 'Deluxe';
    const quietOk =
      cat.specialReq !== 'Quiet zone' ||
      r.specialReq === 'Quiet zone' ||
      r.name.toLowerCase().includes('quiet');
    return roomSizeNum >= catSizeNum && comfortOk && quietOk;
  });

  if (matching.length > 0) return matching[0];
  const sameSize = pool.filter(r => (Number(r.capacity) || sizeRank[r.size] || 2) >= catSizeNum);
  return sameSize[0] || pool[0];
}

function getAlternativeSlots(state, date, excludeSlot) {
  const candidateSlots = ['09:00', '11:00', '14:00', '15:00', '16:00', '17:00'];
  return candidateSlots.filter(slot => {
    if (slot === excludeSlot) return false;
    const count = state.bookings.filter(
      b => b.date === date && b.timeSlot === slot && b.status !== 'Cancelled'
    ).length;
    return count < state.slotCapacity;
  });
}

function calculateBookingAmount(serviceType, days) {
  const d = Math.max(1, Number(days) || 1);
  const rates = {
    Boarding: 2500,
    Grooming: 1800,
    'Boarding & Grooming': 3800,
    'Deluxe Boarding': 4000
  };
  const rate = rates[serviceType] || 2500;
  return rate * d;
}

// USER ACCOUNT REGISTRATION
app.post('/api/signup', (req, res) => {
  const { username, password, name, role } = req.body;
  if (!username || !password || !name || !role) {
    return res.status(400).json({ error: 'All fields (Name, Username, Password, Role) are mandatory!' });
  }

  const state = getHydratedState();
  const existing = state.users.find(u => u.username.toLowerCase() === username.trim().toLowerCase());
  if (existing) {
    return res.status(400).json({ error: `Username "${username}" is already taken.` });
  }

  const newUser = {
    id: `USR-${Date.now()}`,
    username: username.trim(),
    password: password.trim(),
    name: name.trim(),
    role: role.trim()
  };

  state.users.push(newUser);
  saveDb(state);

  res.status(201).json({
    message: `Account created for ${newUser.name} as ${newUser.role}! You can now log in.`,
    user: newUser
  });
});

// USER LOGIN
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const state = getHydratedState();
  const user = state.users.find(u => u.username === username.trim() && u.password === password.trim());
  if (!user) {
    return res.status(401).json({ error: 'Invalid username or password!' });
  }
  res.json({
    message: 'Login successful',
    user: { id: user.id, name: user.name, role: user.role, username: user.username }
  });
});

// ADMIN STAFF MANAGEMENT
app.get('/api/users', requireRoles('Admin'), (_req, res) => {
  const state = getHydratedState();
  res.json({ users: state.users });
});

app.put('/api/users/:userId', requireRoles('Admin'), (req, res) => {
  const { name, role } = req.body;
  const state = getHydratedState();
  const user = state.users.find(u => u.id === req.params.userId);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (name) user.name = name.trim();
  if (role) user.role = role.trim();
  saveDb(state);
  res.json({ message: `Updated account ${user.username}.`, user });
});

app.delete('/api/users/:userId', requireRoles('Admin'), (req, res) => {
  const state = getHydratedState();
  const idx = state.users.findIndex(u => u.id === req.params.userId);
  if (idx === -1) return res.status(404).json({ error: 'User not found.' });
  const removed = state.users.splice(idx, 1)[0];
  saveDb(state);
  res.json({ message: `Account ${removed.username} (${removed.name}) deleted.`, user: removed });
});

app.post('/api/reset', requireRoles('Admin'), (_req, res) => {
  const fresh = resetDb();
  res.json({ message: 'Database reset to clean initial state.', state: fresh });
});

app.get('/api/state', (req, res) => {
  const state = getHydratedState();
  const sanitized = JSON.parse(JSON.stringify(state));
  if (req.actor.role === 'Veterinarian') {
    sanitized.customers = [];
    sanitized.bookings = [];
  }
  if (req.actor.role !== 'Admin') {
    sanitized.users = [];
    sanitized.staffTasks = [];
  }
  res.json({ actor: req.actor, data: sanitized });
});

// TC-01a / TC-01b: DIRECT REAL-TIME CUSTOMER REGISTRATION (NO OTP)
app.post('/api/customers/register', requireRoles('Admin', 'Staff'), (req, res) => {
  const { name, contact, address, email, gender } = req.body;
  if (!name || !contact || !address || !email || !gender) {
    return res.status(400).json({ error: 'All customer fields (Name, Contact, Address, Email, Gender) are required.' });
  }

  const state = getHydratedState();
  const newCust = {
    id: `CUST-${100 + state.customers.length + 1}`,
    name: name.trim(),
    contact: contact.trim(),
    address: address.trim(),
    email: email.trim(),
    gender: gender.trim(),
    registeredBy: req.actor.name || req.actor.role
  };

  state.customers.push(newCust);
  addNotification(
    state,
    'System Onboarding',
    newCust.email,
    `Customer ${newCust.name} (${newCust.id}) registered by ${req.actor.name || req.actor.role}.`
  );
  saveDb(state);

  res.status(201).json({ message: `Customer ${newCust.name} (${newCust.id}) registered!`, customer: newCust });
});

// TC-02a / TC-02b: REAL-TIME SINGLE CAT REGISTRATION
app.post('/api/cats', requireRoles('Admin', 'Staff'), (req, res) => {
  const { customerId, name, breed, age, health, diet, size, comfort, specialReq, vaccineName, expiryDate } = req.body;
  if (!customerId || !name || !breed) {
    return res.status(400).json({ error: 'Customer ID, Cat Name, and Breed are required.' });
  }

  const state = getHydratedState();
  const owner = state.customers.find(c => c.id.toLowerCase() === customerId.trim().toLowerCase());
  if (!owner) {
    return res.status(404).json({ error: `Customer ID "${customerId}" not found. Register customer first.` });
  }

  const duplicate = state.cats.find(
    c =>
      c.customerId.toLowerCase() === customerId.trim().toLowerCase() &&
      c.name.toLowerCase() === name.trim().toLowerCase() &&
      c.breed.toLowerCase() === breed.trim().toLowerCase()
  );
  if (duplicate) {
    return res.status(400).json({ error: `Cat "${name}" (${breed}) already exists under ${customerId}.` });
  }

  const vacExpiry = expiryDate || '2027-12-31';
  const vacStatus = computeVaccinationStatus(vacExpiry);

  const newCat = {
    id: `CAT-${200 + state.cats.length + 1}`,
    customerId: owner.id,
    name: name.trim(),
    breed: breed.trim(),
    age: (age || '1 Year').trim(),
    health: (health || 'Healthy').trim(),
    diet: (diet || 'Standard').trim(),
    size: size || 'Medium',
    comfort: comfort || 'Standard',
    specialReq: specialReq || 'None',
    registeredBy: req.actor.name || req.actor.role,
    vaccination: {
      vaccineName: (vaccineName || 'FVRCP').trim(),
      lastDate: new Date().toISOString().slice(0, 10),
      expiryDate: vacExpiry,
      status: vacStatus
    }
  };

  state.cats.push(newCat);
  saveDb(state);
  res.status(201).json({ message: `Cat "${newCat.name}" (${newCat.id}) registered under ${owner.id}.`, cat: newCat });
});

// TC-03a / TC-03b: BATCH MULTI-CAT REGISTRATION WITH DUPLICATE DETECTION
app.post('/api/cats/batch', requireRoles('Admin', 'Staff'), (req, res) => {
  const { customerId, cats } = req.body;
  if (!customerId || !Array.isArray(cats) || cats.length === 0) {
    return res.status(400).json({ error: 'Customer ID and at least one cat entry are required.' });
  }

  const state = getHydratedState();
  const owner = state.customers.find(c => c.id.toLowerCase() === customerId.trim().toLowerCase());
  if (!owner) return res.status(404).json({ error: `Owner "${customerId}" not found.` });

  const added = [];
  for (const c of cats) {
    if (!c.name || !c.breed) {
      return res.status(400).json({ error: 'All cats require Name and Breed.' });
    }
    const isDuplicate = state.cats.some(
      existing =>
        existing.customerId.toLowerCase() === owner.id.toLowerCase() &&
        existing.name.toLowerCase() === c.name.trim().toLowerCase() &&
        existing.breed.toLowerCase() === c.breed.trim().toLowerCase()
    );
    if (isDuplicate) {
      return res.status(400).json({
        error: `Duplicate cat profile detected: "${c.name.trim()}" (${c.breed.trim()}) already exists under ${owner.id}.`
      });
    }

    const vacExpiry = c.expiryDate || '2027-12-31';
    const newCat = {
      id: `CAT-${200 + state.cats.length + 1}`,
      customerId: owner.id,
      name: c.name.trim(),
      breed: c.breed.trim(),
      age: (c.age || '1 Year').trim(),
      health: (c.health || 'Healthy').trim(),
      diet: (c.diet || 'Standard').trim(),
      size: c.size || 'Medium',
      comfort: c.comfort || 'Standard',
      specialReq: c.specialReq || 'None',
      registeredBy: req.actor.name || req.actor.role,
      vaccination: {
        vaccineName: c.vaccineName || 'FVRCP',
        lastDate: new Date().toISOString().slice(0, 10),
        expiryDate: vacExpiry,
        status: computeVaccinationStatus(vacExpiry)
      }
    };
    state.cats.push(newCat);
    added.push(newCat);
  }

  saveDb(state);
  res.status(201).json({ message: `Created ${added.length} cat profiles for ${owner.id}.`, cats: added });
});

// TC-04a / TC-04b: VACCINATION & HEALTH TRACKING (VET, STAFF & ADMIN)
app.put('/api/cats/:catId/vaccination', requireRoles('Admin', 'Staff', 'Veterinarian'), (req, res) => {
  const { vaccineName, expiryDate, healthNotes, dietNotes } = req.body;
  if (!expiryDate) return res.status(400).json({ error: 'Vaccination Expiry Date is required.' });

  const state = getHydratedState();
  const cat = state.cats.find(c => c.id === req.params.catId);
  if (!cat) return res.status(404).json({ error: 'Cat record not found.' });

  const status = computeVaccinationStatus(expiryDate);
  cat.vaccination = {
    vaccineName: (vaccineName || 'FVRCP').trim(),
    lastDate: new Date().toISOString().slice(0, 10),
    expiryDate,
    status
  };
  if (healthNotes) cat.health = healthNotes.trim();
  if (dietNotes) cat.diet = dietNotes.trim();

  if (status === 'Overdue') {
    addNotification(
      state,
      'Health Alert',
      `Owner (${cat.customerId})`,
      `${cat.name} (${cat.id}) vaccination is Overdue. Room booking restricted until updated.`
    );
  }

  saveDb(state);
  res.json({ message: `Updated medical/vaccination record for ${cat.name} (${cat.id}). Status: ${status}`, cat });
});

// TC-05a / TC-05b / TC-06a: BOOKINGS, ALTERNATIVE SLOTS & SMART ROOM ALLOCATION
app.post('/api/bookings', requireRoles('Admin', 'Staff'), (req, res) => {
  const { customerId, catId, serviceType = 'Boarding', date, timeSlot, days = 1 } = req.body;
  if (!customerId || !catId || !date || !timeSlot) {
    return res.status(400).json({ error: 'Customer, Cat, Date, and Time Slot are required.' });
  }

  const stayDays = Number(days);
  if (!stayDays || isNaN(stayDays) || stayDays < 1) {
    return res.status(400).json({ error: 'Stay Duration (Days) must be a positive number (minimum 1).' });
  }

  const state = getHydratedState();
  const owner = state.customers.find(c => c.id.toLowerCase() === customerId.trim().toLowerCase());
  if (!owner) return res.status(404).json({ error: `Customer "${customerId}" not found.` });

  const cat = state.cats.find(c => c.id === catId);
  if (!cat) return res.status(404).json({ error: `Cat "${catId}" not found.` });

  const currentVacStatus = computeVaccinationStatus(cat.vaccination?.expiryDate);
  cat.vaccination.status = currentVacStatus;
  if (currentVacStatus !== 'Up to date') {
    saveDb(state);
    return res.status(409).json({
      error: `Booking & room allocation restricted: ${cat.name}'s vaccination status is "${currentVacStatus}".`
    });
  }

  const occupied = state.bookings.filter(
    b => b.date === date && b.timeSlot === timeSlot && b.status !== 'Cancelled'
  ).length;
  if (occupied >= state.slotCapacity) {
    const alternatives = getAlternativeSlots(state, date, timeSlot);
    const altMessage =
      alternatives.length > 0
        ? ` Suggested open slots on ${date}: ${alternatives.join(', ')}.`
        : ` No open alternative slots available on ${date}.`;
    return res.status(409).json({
      error: `Time slot ${date} at ${timeSlot} is fully booked!${altMessage}`,
      alternatives
    });
  }

  const room = pickBestRoom(state, cat);
  room.status = 'Occupied';

  const amountDue = calculateBookingAmount(serviceType, stayDays);

  const newBooking = {
    id: String(1000 + state.bookings.length + 1),
    customerId: owner.id,
    catId,
    serviceType,
    date,
    timeSlot,
    days: stayDays,
    roomId: room.id,
    amountDue,
    paymentStatus: 'Unpaid',
    paymentMethod: null,
    status: 'Confirmed'
  };

  state.bookings.push(newBooking);
  addNotification(
    state,
    'Booking & Room',
    owner.id,
    `Booking #${newBooking.id} (${serviceType}, ${stayDays}d) confirmed for ${cat.name} in Room ${room.id}. Due: PKR ${amountDue}`
  );
  saveDb(state);

  res.status(201).json({ message: `Booking #${newBooking.id} confirmed in Room ${room.id} (PKR ${amountDue}).`, booking: newBooking });
});

// MODIFY BOOKING
app.put('/api/bookings/:bookingId', requireRoles('Admin', 'Staff'), (req, res) => {
  const { date, timeSlot, serviceType, days } = req.body;
  const state = getHydratedState();
  const booking = state.bookings.find(b => b.id === String(req.params.bookingId).trim());
  if (!booking) return res.status(404).json({ error: `Booking #${req.params.bookingId} not found.` });

  const nextDate = date || booking.date;
  const nextSlot = timeSlot || booking.timeSlot;
  const nextService = serviceType || booking.serviceType || 'Boarding';
  const nextDays = days !== undefined && days !== '' ? Math.max(1, Number(days)) : booking.days;

  const conflict = state.bookings.filter(
    b => b.id !== booking.id && b.date === nextDate && b.timeSlot === nextSlot && b.status !== 'Cancelled'
  ).length;
  if (conflict >= state.slotCapacity) {
    const alternatives = getAlternativeSlots(state, nextDate, nextSlot);
    return res.status(409).json({
      error: `Slot ${nextDate} at ${nextSlot} is already full.${alternatives.length ? ` Open slots: ${alternatives.join(', ')}.` : ''}`,
      alternatives
    });
  }

  booking.date = nextDate;
  booking.timeSlot = nextSlot;
  booking.serviceType = nextService;
  booking.days = nextDays;
  booking.amountDue = calculateBookingAmount(nextService, nextDays);
  if (booking.paidAmount && booking.paidAmount < booking.amountDue) {
    booking.paymentStatus = 'Unpaid';
  }

  addNotification(
    state,
    'Booking Update',
    booking.customerId,
    `Booking #${booking.id} updated (${nextService}, ${nextDays}d on ${nextDate} at ${nextSlot}).`
  );
  saveDb(state);
  res.json({ message: `Booking #${booking.id} updated! New Total: PKR ${booking.amountDue}.`, booking });
});

// TC-05c: CANCEL BOOKING & RELEASE ROOM
app.post('/api/bookings/:bookingId/cancel', requireRoles('Admin', 'Staff'), (req, res) => {
  const state = getHydratedState();
  const booking = state.bookings.find(b => b.id === String(req.params.bookingId).trim());
  if (!booking) return res.status(404).json({ error: `Booking #${req.params.bookingId} not found.` });

  booking.status = 'Cancelled';
  const hasOtherActiveOnRoom = state.bookings.some(
    b => b.id !== booking.id && b.roomId === booking.roomId && b.status === 'Confirmed'
  );
  if (!hasOtherActiveOnRoom) {
    const room = state.rooms.find(r => r.id === booking.roomId);
    if (room) room.status = 'Available';
  }

  addNotification(state, 'Booking Cancelled', booking.customerId, `Booking #${booking.id} cancelled; Room ${booking.roomId} released.`);
  saveDb(state);
  res.json({ message: `Booking #${booking.id} cancelled and Room ${booking.roomId} released.`, booking });
});

// TC-06b / TC-07a: CARE SCHEDULE GENERATION (FEEDING, GROOMING, PLAYTIME, MEDICATION)
app.post('/api/care-schedules/generate', requireRoles('Admin', 'Staff'), (req, res) => {
  const {
    bookingId,
    days = 2,
    grooming = 'Brushing & Coat Check',
    playtime = '30-min Interactive Play',
    medication = 'Routine Check'
  } = req.body;
  const state = getHydratedState();
  const booking = state.bookings.find(b => b.id === String(bookingId).trim());
  if (!booking) return res.status(404).json({ error: `Booking #${bookingId} not found.` });

  const cat = state.cats.find(c => c.id === booking.catId);
  const dietLabel = cat?.diet && cat.diet !== 'Standard' ? ` (${cat.diet})` : '';

  state.careSchedules = state.careSchedules.filter(c => c.bookingId !== booking.id);
  const numDays = Math.max(1, Number(days));

  for (let d = 1; d <= numDays; d++) {
    state.careSchedules.push({
      id: `CARE-${booking.id}-D${d}-1`,
      bookingId: booking.id,
      catId: booking.catId,
      customerId: booking.customerId,
      day: d,
      time: '09:00',
      category: 'Feeding',
      detail: `Morning Feeding${dietLabel}`,
      completed: false
    });
    state.careSchedules.push({
      id: `CARE-${booking.id}-D${d}-2`,
      bookingId: booking.id,
      catId: booking.catId,
      customerId: booking.customerId,
      day: d,
      time: '11:30',
      category: 'Grooming',
      detail: grooming.trim(),
      completed: false
    });
    state.careSchedules.push({
      id: `CARE-${booking.id}-D${d}-3`,
      bookingId: booking.id,
      catId: booking.catId,
      customerId: booking.customerId,
      day: d,
      time: '14:00',
      category: 'Playtime',
      detail: playtime.trim(),
      completed: false
    });
    state.careSchedules.push({
      id: `CARE-${booking.id}-D${d}-4`,
      bookingId: booking.id,
      catId: booking.catId,
      customerId: booking.customerId,
      day: d,
      time: '17:00',
      category: 'Medication',
      detail: medication.trim(),
      completed: false
    });
  }

  saveDb(state);
  res.status(201).json({
    message: `Generated daily care schedule (Feeding, Grooming, Playtime, Medication) for Booking #${booking.id} (${numDays} day(s)).`
  });
});

app.post('/api/care-schedules/:taskId/complete', requireRoles('Admin', 'Staff'), (req, res) => {
  const state = getHydratedState();
  const task = state.careSchedules.find(c => c.id === req.params.taskId);
  if (!task) return res.status(404).json({ error: 'Care task not found.' });
  task.completed = true;
  task.completedBy = req.actor.name || req.actor.role;
  task.completedAt = new Date().toISOString();
  addNotification(
    state,
    'Care Update',
    `Owner (${task.customerId})`,
    `${task.category} "${task.detail}" completed for Cat ${task.catId}.`
  );
  saveDb(state);
  res.json({ message: 'Care task completed and owner notification logged.' });
});

// TC-08a / TC-08b / TC-08c: PAYMENT & INVOICING
app.post('/api/billing/pay', requireRoles('Admin', 'Staff'), (req, res) => {
  const { bookingId, amountPaid, paymentMethod = 'Cash' } = req.body;
  const state = getHydratedState();
  const booking = state.bookings.find(b => b.id === String(bookingId).trim());
  if (!booking) return res.status(404).json({ error: `Booking #${bookingId} not found.` });

  const paid = Number(amountPaid);
  if (!amountPaid || isNaN(paid) || paid < booking.amountDue) {
    return res.status(400).json({
      error: `Insufficient payment! Total Due: PKR ${booking.amountDue}. Status remains Unpaid.`
    });
  }

  booking.paymentStatus = 'Paid';
  booking.paymentMethod = paymentMethod;
  booking.paidAmount = paid;
  booking.changeReturned = paymentMethod === 'Cash' ? paid - booking.amountDue : 0;
  booking.receiptId = `RCP-${booking.id}-${Date.now().toString().slice(-4)}`;
  booking.paidAt = new Date().toISOString();

  addNotification(
    state,
    'Invoice & Payment',
    booking.customerId,
    `Receipt ${booking.receiptId}: PKR ${paid} via ${paymentMethod} for Booking #${booking.id}. Status: PAID.`
  );
  saveDb(state);

  res.json({
    message: `Payment via ${paymentMethod} recorded! Booking #${booking.id} is PAID (Receipt: ${booking.receiptId}).`,
    booking
  });
});

// TC-09 (FR-06): STAFF TASK DASHBOARD & ADMIN MONITORING — ADMIN ONLY
app.post('/api/tasks', requireRoles('Admin'), (req, res) => {
  const { title, assignedTo, deadline, emergency = false } = req.body;
  if (!title) return res.status(400).json({ error: 'Task Title is required.' });
  const state = getHydratedState();
  const isEmergency = Boolean(emergency);
  const newTask = {
    id: `TSK-${Date.now()}`,
    title: title.trim(),
    assignedTo: (assignedTo || 'Staff Member').trim(),
    createdBy: req.actor.name,
    deadline: deadline || null,
    emergency: isEmergency,
    overdue: false,
    status: isEmergency ? 'Emergency - Assigned' : 'Assigned'
  };
  state.staffTasks.push(newTask);
  if (isEmergency) {
    addNotification(
      state,
      'Emergency Task',
      newTask.assignedTo,
      `EMERGENCY task "${newTask.title}" assigned to ${newTask.assignedTo}.`
    );
  }
  saveDb(state);
  res.status(201).json({
    message: `${isEmergency ? 'EMERGENCY task' : 'Task'} "${newTask.title}" assigned to ${newTask.assignedTo}.`,
    task: newTask
  });
});

app.put('/api/tasks/:taskId/reassign', requireRoles('Admin'), (req, res) => {
  const { assignedTo } = req.body;
  if (!assignedTo) return res.status(400).json({ error: 'New assignee name is required.' });
  const state = getHydratedState();
  const task = state.staffTasks.find(t => t.id === req.params.taskId);
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  const prevAssignee = task.assignedTo;
  task.assignedTo = assignedTo.trim();
  addNotification(
    state,
    'Task Reassigned',
    task.assignedTo,
    `Task "${task.title}" (${task.id}) reassigned from ${prevAssignee} to ${task.assignedTo}.`
  );
  saveDb(state);
  res.json({ message: `Task "${task.title}" reassigned to ${task.assignedTo}.`, task });
});

app.post('/api/tasks/check-overdue', requireRoles('Admin'), (_req, res) => {
  const state = getHydratedState();
  const now = Date.now();
  let flagged = 0;
  for (const t of state.staffTasks) {
    if (t.status !== 'Completed' && t.deadline && Date.parse(t.deadline) < now && !t.overdue) {
      t.overdue = true;
      t.status = 'Overdue';
      flagged += 1;
      addNotification(
        state,
        'Missed-Task Alert',
        `Admin & ${t.assignedTo}`,
        `Task "${t.title}" (${t.id}) missed its deadline (${t.deadline})!`
      );
    }
  }
  saveDb(state);
  res.json({ message: `Overdue scan complete. ${flagged} missed task(s) flagged.` });
});

app.post('/api/tasks/:taskId/complete', requireRoles('Admin'), (req, res) => {
  const state = getHydratedState();
  const task = state.staffTasks.find(t => t.id === req.params.taskId);
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  task.status = 'Completed';
  task.overdue = false;
  task.completedBy = req.actor.name || req.actor.role;
  saveDb(state);
  res.json({ message: `Task "${task.title}" marked Completed.` });
});

app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`Cat Castle System running at http://localhost:${PORT}`));