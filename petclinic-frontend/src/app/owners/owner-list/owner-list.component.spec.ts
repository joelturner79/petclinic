/* tslint:disable:no-unused-variable */

import { ComponentFixture, TestBed, waitForAsync } from '@angular/core/testing';
import {By} from '@angular/platform-browser';
import {DebugElement, NO_ERRORS_SCHEMA} from '@angular/core';

import {OwnerListComponent} from './owner-list.component';
import {FormsModule} from '@angular/forms';
import {ActivatedRoute} from '@angular/router';
import { OwnerService } from '../owner.service';
import {Owner} from '../owner';
import {Observable, of, Subject} from 'rxjs';
import {RouterTestingModule} from '@angular/router/testing';
import {CommonModule} from '@angular/common';
import {PartsModule} from '../../parts/parts.module';
import {ActivatedRouteStub} from '../../testing/router-stubs';
import {OwnerDetailComponent} from '../owner-detail/owner-detail.component';
import {OwnersModule} from '../owners.module';
import {DummyComponent} from '../../testing/dummy.component';
import {OwnerAddComponent} from '../owner-add/owner-add.component';
import {OwnerEditComponent} from '../owner-edit/owner-edit.component';
import {NoopAnimationsModule} from '@angular/platform-browser/animations';
import {HarnessLoader} from '@angular/cdk/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {MatSortHarness} from '@angular/material/sort/testing';
import {MatPaginatorHarness} from '@angular/material/paginator/testing';
import {MatSelectHarness} from '@angular/material/select/testing';
import Spy = jasmine.Spy;


class OwnerServiceStub {
  getOwners(): Observable<Owner[]> {
    return of();
  }

  searchOwners(lastName: string): Observable<Owner[]> {
    return of();
  }
}

describe('OwnerListComponent', () => {

  let component: OwnerListComponent;
  let fixture: ComponentFixture<OwnerListComponent>;
  let ownerService = new OwnerServiceStub();
  let getOwnersSpy: Spy;
  let searchOwnersSpy: Spy;
  let de: DebugElement;
  let el: HTMLElement;


  const testOwner: Owner = {
    id: 1,
    firstName: 'George',
    lastName: 'Franklin',
    address: '110 W. Liberty St.',
    city: 'Madison',
    telephone: '6085551023',
    pets: []
  };
  let testOwners: Owner[];

  beforeEach(waitForAsync(() => {
    TestBed.configureTestingModule({
      declarations: [DummyComponent],
      schemas: [NO_ERRORS_SCHEMA],
      imports: [CommonModule, FormsModule, PartsModule, OwnersModule, NoopAnimationsModule,
        RouterTestingModule.withRoutes(
          [{path: 'owners', component: OwnerListComponent},
            {path: 'owners/add', component: OwnerAddComponent},
            {path: 'owners/:id', component: OwnerDetailComponent},
            {path: 'owners/:id/edit', component: OwnerEditComponent}
          ])],
      providers: [
        {provide: OwnerService, useValue: ownerService},
        {provide: ActivatedRoute, useClass: ActivatedRouteStub}
      ]
    })
      .compileComponents();
  }));

  beforeEach(() => {
    testOwners = [testOwner];

    fixture = TestBed.createComponent(OwnerListComponent);
    component = fixture.componentInstance;
    ownerService = fixture.debugElement.injector.get(OwnerService);
    getOwnersSpy = spyOn(ownerService, 'getOwners')
      .and.returnValue(of(testOwners));
    searchOwnersSpy = spyOn(ownerService, 'searchOwners')
      .and.returnValue(of(testOwners));

  });

  it('should create OwnerListComponent', () => {
    expect(component).toBeTruthy();
  });

  it('should call ngOnInit() method', () => {
    fixture.detectChanges();
    expect(getOwnersSpy.calls.any()).toBe(true, 'getOwners called');
  });


  it(' should show full name after getOwners observable (async) ', waitForAsync(() => {
    fixture.detectChanges();
    fixture.whenStable().then(() => { // wait for async getOwners
      fixture.detectChanges();        // update view with name
      de = fixture.debugElement.query(By.css('.ownerFullName'));
      el = de.nativeElement;
      expect(el.innerText).toBe((testOwner.firstName.toString() + ' ' + testOwner.lastName.toString()));
    });
  }));

  it('searchByLastName should call getOwners for empty term', () => {
    getOwnersSpy.calls.reset();
    searchOwnersSpy.calls.reset();

    component.searchByLastName('');

    expect(getOwnersSpy).toHaveBeenCalled();
    expect(searchOwnersSpy).not.toHaveBeenCalled();
  });

  it('searchByLastName should call searchOwners for non-empty term', () => {
    getOwnersSpy.calls.reset();
    searchOwnersSpy.calls.reset();

    component.searchByLastName('Fr');

    expect(searchOwnersSpy).toHaveBeenCalledWith('Fr');
    expect(getOwnersSpy).not.toHaveBeenCalled();
  });

  // The page loads every owner on open; a search typed before that answer arrives must
  // not be overwritten by it when it finally does.
  it('a search is not overwritten by the initial load answering late', () => {
    const initialLoad = new Subject<Owner[]>();
    getOwnersSpy.and.returnValue(initialLoad);
    fixture.detectChanges();

    component.searchByLastName('Franklin');
    initialLoad.next([testOwner, {...testOwner, id: 2, lastName: 'Davis'}]);

    expect(component.owners).toEqual([testOwner]);
  });

  describe('the owners grid', () => {
    let loader: HarnessLoader;

    const ownerNamed = (id: number, firstName: string, lastName: string): Owner =>
      ({...testOwner, id, firstName, lastName});
    const manyOwners = (count: number): Owner[] =>
      Array.from({length: count}, (_, i) => ownerNamed(i + 1, 'Owner', `Number${String(i + 1).padStart(2, '0')}`));
    const listedNames = (): string[] =>
      fixture.debugElement.queryAll(By.css('td.ownerFullName'))
        .map(cell => cell.nativeElement.textContent.trim());

    function showOwners(owners: Owner[]) {
      getOwnersSpy.and.returnValue(of(owners));
      fixture.detectChanges();
      loader = TestbedHarnessEnvironment.loader(fixture);
    }

    it('sorts by a column when its header is clicked, and reverses on the second click', async () => {
      showOwners([ownerNamed(1, 'Carl', 'Zed'), ownerNamed(2, 'Ann', 'Adams'), ownerNamed(3, 'Bo', 'Moss')]);
      const sort = await loader.getHarness(MatSortHarness);
      const [nameHeader] = await sort.getSortHeaders({label: 'Name'});

      await nameHeader.click();
      expect(listedNames()).toEqual(['Ann Adams', 'Bo Moss', 'Carl Zed']);

      await nameHeader.click();
      expect(listedNames()).toEqual(['Carl Zed', 'Bo Moss', 'Ann Adams']);
    });

    it('makes every column sortable', async () => {
      showOwners([testOwner]);
      const sort = await loader.getHarness(MatSortHarness);
      const labels = await Promise.all((await sort.getSortHeaders()).map(header => header.getLabel()));

      expect(labels).toEqual(['Name', 'Address', 'City', 'Telephone', 'Pets']);
    });

    it('sorts by city', async () => {
      showOwners([{...testOwner, id: 1, city: 'Vienna'}, {...testOwner, id: 2, city: 'London'}]);
      const sort = await loader.getHarness(MatSortHarness);
      const [cityHeader] = await sort.getSortHeaders({label: 'City'});

      await cityHeader.click();

      const cities = fixture.debugElement.queryAll(By.css('td.mat-column-city'))
        .map(cell => cell.nativeElement.textContent.trim());
      expect(cities).toEqual(['London', 'Vienna']);
    });

    it('offers pages of 5, 10 or 20 owners and shows 10 by default', async () => {
      showOwners(manyOwners(25));
      const paginator = await loader.getHarness(MatPaginatorHarness);
      const pageSizeSelect = await loader.getHarness(MatSelectHarness);

      await pageSizeSelect.open();
      const options = await Promise.all((await pageSizeSelect.getOptions()).map(option => option.getText()));
      await pageSizeSelect.close();

      expect(options).toEqual(['5', '10', '20']);
      expect(await paginator.getPageSize()).toBe(10);
      expect(listedNames().length).toBe(10);
    });

    it('limits the rows shown to the chosen page size', async () => {
      showOwners(manyOwners(25));
      const paginator = await loader.getHarness(MatPaginatorHarness);

      await paginator.setPageSize(5);
      expect(listedNames().length).toBe(5);

      await paginator.setPageSize(20);
      expect(listedNames().length).toBe(20);

      await paginator.goToNextPage();
      expect(listedNames()).toEqual(['Owner Number21', 'Owner Number22', 'Owner Number23',
        'Owner Number24', 'Owner Number25']);
    });

    it('goes back to the first page on a new search', async () => {
      showOwners(manyOwners(25));
      const paginator = await loader.getHarness(MatPaginatorHarness);
      await paginator.goToNextPage();
      expect(await paginator.getRangeLabel()).toBe('11 – 20 of 25');

      searchOwnersSpy.and.returnValue(of(manyOwners(15)));
      component.searchByLastName('Number');
      fixture.detectChanges();

      expect(await paginator.getRangeLabel()).toBe('1 – 10 of 15');
      expect(listedNames()[0]).toBe('Owner Number01');
    });
  });

});
