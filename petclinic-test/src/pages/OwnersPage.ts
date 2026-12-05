import {expect, Locator, Page} from '@playwright/test';
import {OwnerPage} from './OwnerPage';

/** /owners: the search form and the table of the owners it found. */
export class OwnersPage {
  readonly heading: Locator;
  readonly lastNameSearch: Locator;
  readonly findOwnerButton: Locator;
  /** One cell per owner listed, reading "First Last". */
  readonly ownerNames: Locator;
  readonly pageSize: Locator;
  readonly nextPage: Locator;
  readonly previousPage: Locator;
  readonly firstPage: Locator;
  /** e.g. "1 – 10 of 23" */
  readonly pageRange: Locator;

  constructor(private readonly page: Page) {
    this.heading = page.getByRole('heading', {name: 'Owners', exact: true});
    this.lastNameSearch = page.locator('#search-owner-form #lastName');
    this.findOwnerButton = page.getByRole('button', {name: 'Find Owner'});
    this.ownerNames = page.locator('#ownersTable td.ownerFullName');
    const paginator = page.locator('#ownersTable mat-paginator');
    this.pageSize = paginator.getByRole('combobox');
    this.nextPage = paginator.getByRole('button', {name: 'Next page'});
    this.previousPage = paginator.getByRole('button', {name: 'Previous page'});
    this.firstPage = paginator.getByRole('button', {name: 'First page'});
    this.pageRange = paginator.locator('.mat-mdc-paginator-range-label');
  }

  static async open(page: Page): Promise<OwnersPage> {
    await page.goto('/owners');
    return OwnersPage.shown(page);
  }

  /** The page a flow lands on, e.g. after a new owner is saved. */
  static async shown(page: Page): Promise<OwnersPage> {
    await expect(page).toHaveURL(/\/owners$/);
    const owners = new OwnersPage(page);
    await expect(owners.heading).toBeVisible({timeout: 10_000});
    return owners;
  }

  async searchByLastName(lastName: string): Promise<void> {
    await this.lastNameSearch.fill(lastName);
    await this.findOwnerButton.click();
  }

  async listedOwnerNames(): Promise<string[]> {
    return (await this.ownerNames.allTextContents()).map((t) => t.trim().replace(/\s+/g, ' ')).filter(Boolean);
  }

  async showPagesOf(rows: 5 | 10 | 20): Promise<void> {
    await this.pageSize.click();
    await this.page.getByRole('option', {name: String(rows), exact: true}).click();
  }

  async sortBy(column: string): Promise<void> {
    await this.page.locator('#ownersTable').getByRole('columnheader', {name: column}).click();
  }

  /** Every owner the search found, across all pages: the grid shows one page at a time. */
  async allListedOwnerNames(): Promise<string[]> {
    await this.showPagesOf(20);
    if (await this.firstPage.isEnabled()) await this.firstPage.click();
    const names = await this.listedOwnerNames();
    while (await this.nextPage.isEnabled()) {
      const firstOnPage = await this.ownerNames.first().textContent();
      await this.nextPage.click();
      await expect(this.ownerNames.first()).not.toHaveText(firstOnPage ?? '');
      names.push(...await this.listedOwnerNames());
    }
    return names;
  }

  async openOwner(fullName: string): Promise<OwnerPage> {
    await this.ownerNames.getByRole('link', {name: fullName}).click();
    return OwnerPage.shown(this.page);
  }
}
