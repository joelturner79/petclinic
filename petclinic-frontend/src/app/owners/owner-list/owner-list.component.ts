import {Component, OnInit, ViewChild} from '@angular/core';
import {OwnerService} from '../owner.service';
import {Owner} from '../owner';
import {Router} from '@angular/router';
import { finalize } from 'rxjs/operators';
import {Subscription} from 'rxjs';
import {MatTableDataSource} from '@angular/material/table';
import {MatSort} from '@angular/material/sort';
import {MatPaginator} from '@angular/material/paginator';

@Component({
  selector: 'app-owner-list',
  templateUrl: './owner-list.component.html',
  styleUrls: ['./owner-list.component.css']
})
export class OwnerListComponent implements OnInit {
  readonly columns = ['name', 'address', 'city', 'telephone', 'pets'];
  readonly pageSizeOptions = [5, 10, 20];
  readonly dataSource = new MatTableDataSource<Owner>([]);
  errorMessage: string;
  lastName: string;
  listOfOwnersWithLastName: Owner[];
  isOwnersDataReceived: boolean = false;
  private ownerList: Owner[];
  private load: Subscription;

  constructor(private router: Router, private ownerService: OwnerService) {
    this.dataSource.sortingDataAccessor = sortKeyOf;
  }

  // The table sits under an *ngIf, so sort and paginator appear only once owners have arrived.
  @ViewChild(MatSort) set sort(sort: MatSort) {
    this.dataSource.sort = sort;
  }

  @ViewChild(MatPaginator) set paginator(paginator: MatPaginator) {
    this.dataSource.paginator = paginator;
  }

  get owners(): Owner[] {
    return this.ownerList;
  }

  set owners(owners: Owner[]) {
    this.ownerList = owners;
    this.dataSource.data = owners ?? [];
  }

  ngOnInit() {
    this.load = this.ownerService.getOwners().pipe(
      finalize(() => {
        this.isOwnersDataReceived = true;
      })
    ).subscribe(
      owners => this.owners = owners,
      error => this.errorMessage = error as any);
  }

  onSelect(owner: Owner) {
    this.router.navigate(['/owners', owner.id]);
  }

  addOwner() {
    this.router.navigate(['/owners/add']);
  }

  // Only the latest query may answer: a search sent while the initial load is still in
  // flight would otherwise be overwritten by the full list when it lands afterwards.
  searchByLastName(lastName: string) {
    this.load?.unsubscribe();
    const owners$ = lastName ? this.ownerService.searchOwners(lastName) : this.ownerService.getOwners();
    this.load = owners$.subscribe(
      owners => this.showSearchResult(owners),
      () => this.owners = null);
  }

  private showSearchResult(owners: Owner[]) {
    this.owners = owners;
    this.dataSource.paginator?.firstPage();
  }
}

function sortKeyOf(owner: Owner, column: string): string {
  const sortKeys: Record<string, string> = {
    name: `${owner.lastName} ${owner.firstName}`,
    address: owner.address,
    city: owner.city,
    telephone: owner.telephone,
    pets: (owner.pets ?? []).map(pet => pet.name).join(', ')
  };
  return (sortKeys[column] ?? '').toLowerCase();
}
