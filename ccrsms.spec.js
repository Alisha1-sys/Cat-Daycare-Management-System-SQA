const { test, expect } = require('@playwright/test');

const BASE_URL = 'http://localhost:3000';

async function loginAs(page, username, password) {
  await page.goto(BASE_URL);
  await page.fill('#loginUsername', username);
  await page.fill('#loginPassword', password);
  await page.click('#loginForm button[type="submit"]');
  await expect(page.locator('#appContainer')).toBeVisible();
}

test.describe('CCRSMS Automated UI & RBAC Suite (Multiple Test Cases)', () => {
  test.beforeEach(async ({ request }) => {
    const res = await request.post(`${BASE_URL}/api/reset`, {
      headers: { 'x-user-role': 'Admin', 'x-user-name': 'System Admin' }
    });
    expect(res.ok()).toBeTruthy();
  });

  // TC-01b: Negative Customer Registration (Missing mandatory fields blocked)
  test('TC-01b: Blocks customer registration when mandatory fields are blank', async ({ page }) => {
    await loginAs(page, 'staff', '123');
    await page.fill('#cContact', '0300-1234567');
    await page.click('#custForm button[type="submit"]');
    await expect(page.locator('#customerList')).toContainText('No registered customers yet.');
  });

  // TC-02a & TC-02b: Single Cat Profiling + Validation
  test('TC-02a & TC-02b: Single cat creation and missing field validation', async ({ page }) => {
    await loginAs(page, 'staff', '123');

    await page.fill('#cName', 'Sara');
    await page.fill('#cContact', '0300-1234567');
    await page.fill('#cAddress', 'F-10/3, Islamabad');
    await page.fill('#cEmail', 'sara@example.com');
    await page.selectOption('#cGender', 'Female');
    await page.click('#custForm button[type="submit"]');
    await expect(page.locator('#customerList')).toContainText('CUST-101');

    await page.click('[data-target="screen-cats"]');

    await page.fill('#catOwnerId', 'CUST-101');
    await page.click('#singleCatForm button[type="submit"]');
    await expect(page.locator('#catList')).toContainText('No cats registered yet.');

    await page.fill('#catName', 'Milo');
    await page.selectOption('#catBreed', 'Persian');
    await page.fill('#catAge', '2 Years');
    await page.selectOption('#catDiet', 'Grain-free dry');
    await page.selectOption('#catHealth', 'Healthy');
    await page.click('#singleCatForm button[type="submit"]');
    await expect(page.locator('#catList')).toContainText('Milo (Persian, 2 Years)');
  });

  // TC-03a & TC-03b: Batch Cat Creation + Duplicate Detection
  test('TC-03a & TC-03b: Batch multi-cat registration and duplicate prevention', async ({ page }) => {
    await loginAs(page, 'staff', '123');

    await page.fill('#cName', 'Sara');
    await page.fill('#cContact', '0300-1234567');
    await page.fill('#cAddress', 'F-10/3, Islamabad');
    await page.fill('#cEmail', 'sara@example.com');
    await page.selectOption('#cGender', 'Female');
    await page.click('#custForm button[type="submit"]');

    await page.click('[data-target="screen-cats"]');

    await page.fill('#catOwnerId', 'CUST-101');
    await page.fill('#bCatName1', 'Luna');
    await page.selectOption('#bCatBreed1', 'Siamese');
    await page.fill('#bCatName2', 'Simba');
    await page.selectOption('#bCatBreed2', 'British Shorthair');
    await page.click('#batchCatBtn');
    await expect(page.locator('#catList')).toContainText('Luna (Siamese');
    await expect(page.locator('#catList')).toContainText('Simba (British Shorthair');

    await page.click('#batchCatBtn');
    await expect(page.locator('#globalBanner')).toContainText('Duplicate cat profile detected');
  });

  // TC-06b: Automated 3-Day Care Schedule Generation
  test('TC-06b: Generates 3-day care schedule for active booking', async ({ page, request }) => {
    await request.post(`${BASE_URL}/api/customers/register`, {
      headers: { 'x-user-role': 'Staff', 'x-user-name': 'Resort Staff' },
      data: { name: 'Sara', contact: '0300-1234567', address: 'F-10', email: 'sara@example.com', gender: 'Female' }
    });
    await request.post(`${BASE_URL}/api/cats`, {
      headers: { 'x-user-role': 'Staff', 'x-user-name': 'Resort Staff' },
      data: { customerId: 'CUST-101', name: 'Milo', breed: 'Persian', expiryDate: '2027-12-31' }
    });
    await request.post(`${BASE_URL}/api/bookings`, {
      headers: { 'x-user-role': 'Staff', 'x-user-name': 'Resort Staff' },
      data: { customerId: 'CUST-101', catId: 'CAT-201', date: '2026-12-20', timeSlot: '15:00', days: 3 }
    });

    await loginAs(page, 'staff', '123');
    await page.click('[data-target="screen-care"]');
    await page.fill('#careBookingId', '1001');
    await page.fill('#careDays', '3');
    await page.selectOption('#careMedication', { index: 1 });
    const rawLabel = (await page.locator('#careMedication option:checked').textContent()).trim();
    const expectedMed = rawLabel.replace(/^Medication:\s*/i, '');
    await page.click('#careGenForm button[type="submit"]');

    await expect(page.locator('#careList')).toContainText(`Day 3 [17:00] [Medication] ${expectedMed}`);
  });

  // TC-10a & TC-10b: Role-Based Access Control (Vet vs Staff vs Admin)
  test('TC-10a & TC-10b: Enforces RBAC navigation and screen access for Vet, Staff, and Admin', async ({ page }) => {
    await loginAs(page, 'vet', '123');
    await expect(page.locator('[data-target="screen-vaccines"]')).toBeVisible();
    await expect(page.locator('[data-target="screen-alerts"]')).toBeVisible();
    await expect(page.locator('[data-target="screen-billing"]')).toBeHidden();
    await expect(page.locator('[data-target="screen-customers"]')).toBeHidden();
    await page.click('#logoutBtn');

    await loginAs(page, 'staff', '123');
    await expect(page.locator('[data-target="screen-customers"]')).toBeVisible();
    await expect(page.locator('[data-target="screen-tasks"]')).toBeHidden();
    await page.click('#logoutBtn');

    await loginAs(page, 'admin', '123');
    await expect(page.locator('[data-target="screen-tasks"]')).toBeVisible();
    await page.click('[data-target="screen-tasks"]');
    await expect(page.locator('#adminStaffMonitor')).toBeVisible();
  });
});