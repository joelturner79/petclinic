import axios from 'axios';
import {test, expect} from './support/trace-fixture';
import {OwnersPage} from './pages/OwnersPage';

// Issue #25: the Owners grid sorts by any column and pages through owners 5, 10 or 20 at a time.
//
// The local stack has no DB reset, so the database may hold any number of other owners. Each test
// creates 23 owners under a last-name prefix of its own and searches for it, so the counts below
// are exact; it deletes them again afterwards.

const API = process.env.API_BASE_URL || 'http://localhost:8080/api';
const OWNER_COUNT = 23;

function uniquePrefix(): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  let suffix = '';
  for (let i = 0; i < 6; i++) suffix += letters[Math.floor(Math.random() * letters.length)];
  return `Grid${suffix}`;
}

const prefix = uniquePrefix();
/** `<prefix>01` … `<prefix>23`, already in the order a sort by Name must produce. */
const lastNames = Array.from({length: OWNER_COUNT}, (_, i) => `${prefix}${String(i + 1).padStart(2, '0')}`);
const fullNames = (names: string[]) => names.map(lastName => `Owner ${lastName}`);
let createdIds: number[] = [];

/** Created out of order, so the table's own order cannot pass for a sort. */
async function createOwners(): Promise<void> {
  const interleaved = [...lastNames.filter((_, i) => i % 2), ...lastNames.filter((_, i) => i % 2 === 0)];
  for (const lastName of interleaved) {
    const res = await axios.post(`${API}/owners`, {firstName: 'Owner', lastName,
      address: '1 Paging Lane', city: 'Pageton', telephone: '0123456789'});
    createdIds.push(Number(String(res.headers.location).split('/').pop()));
  }
}

async function deleteOwners(): Promise<void> {
  for (const id of createdIds) await axios.delete(`${API}/owners/${id}`, {validateStatus: () => true});
  createdIds = [];
}

async function openOnlyTheseOwners(page: Parameters<typeof OwnersPage.open>[0]): Promise<OwnersPage> {
  const owners = await OwnersPage.open(page);
  await owners.searchByLastName(prefix);
  await expect(owners.pageRange).toHaveText(`1 – 10 of ${OWNER_COUNT}`);
  return owners;
}

test.describe('#25 the Owners grid is paginated and sortable', () => {

  test.beforeEach(createOwners);
  test.afterEach(deleteOwners);

  test('shows 10 owners per page by default, and 5 or 20 on request', async ({page}) => {
    const owners = await OwnersPage.open(page);
    await expect(owners.ownerNames).toHaveCount(10);

    await owners.searchByLastName(prefix);
    await expect(owners.pageRange).toHaveText(`1 – 10 of ${OWNER_COUNT}`);
    await expect(owners.ownerNames).toHaveCount(10);

    await owners.showPagesOf(5);
    await expect(owners.ownerNames).toHaveCount(5);

    await owners.showPagesOf(20);
    await expect(owners.ownerNames).toHaveCount(20);
  });

  test('next and previous page walk through the owners', async ({page}) => {
    const owners = await openOnlyTheseOwners(page);
    await owners.sortBy('Name');
    await expect(owners.previousPage).toBeDisabled();

    await owners.nextPage.click();
    await expect(owners.pageRange).toHaveText(`11 – 20 of ${OWNER_COUNT}`);
    await expect(owners.ownerNames).toHaveText(fullNames(lastNames.slice(10, 20)));

    await owners.nextPage.click();
    await expect(owners.ownerNames).toHaveText(fullNames(lastNames.slice(20)));
    await expect(owners.nextPage).toBeDisabled();

    await owners.previousPage.click();
    await expect(owners.ownerNames).toHaveText(fullNames(lastNames.slice(10, 20)));
  });

  test('clicking a column header sorts by it, and clicking it again reverses the order', async ({page}) => {
    const owners = await openOnlyTheseOwners(page);
    await owners.showPagesOf(5);

    await owners.sortBy('Name');
    await expect(owners.ownerNames).toHaveText(fullNames(lastNames.slice(0, 5)));

    await owners.sortBy('Name');
    await expect(owners.ownerNames).toHaveText(fullNames([...lastNames].reverse().slice(0, 5)));
  });

  test('a new search starts again on the first page', async ({page}) => {
    const owners = await openOnlyTheseOwners(page);
    await owners.nextPage.click();
    await expect(owners.pageRange).toHaveText(`11 – 20 of ${OWNER_COUNT}`);

    await owners.searchByLastName(`${prefix}1`);

    await expect(owners.pageRange).toHaveText('1 – 10 of 10');
  });
});
