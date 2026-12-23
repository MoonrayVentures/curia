// qbo-refs.ts — QuickBooks ids by name, for building the entries that post a bank row (ADR-109). A port of `Refs` in
// books/posting.py: a name must match exactly one entry, so a missing or ambiguous name sends the row to the owner to enter
// by hand rather than guessing. The data is read once and handed in, so building an entry never touches QuickBooks.

import { queryAll } from '../qbo-lines.js';
import type { QboQueryPort } from '../qbo-balances.js';

export interface AccountRec { Id: string; Name?: string; FullyQualifiedName?: string; AccountType?: string; AccountSubType?: string }
export interface NamedRec { Id: string; Name?: string; FullyQualifiedName?: string; DisplayName?: string }

export interface RefData {
  accounts: AccountRec[];
  classes: NamedRec[];
  /** QuickBooks calls a location a "Department". */
  departments: NamedRec[];
  taxCodes: NamedRec[];
  vendors: NamedRec[];
}

/** The row needs a person. The reason is shown to the owner, in words. */
export class Unpostable extends Error {}

export async function loadRefData(qbo: QboQueryPort): Promise<RefData> {
  const [accounts, classes, departments, taxCodes, vendors] = await Promise.all([
    queryAll<AccountRec>(qbo, 'Account'), queryAll<NamedRec>(qbo, 'Class'), queryAll<NamedRec>(qbo, 'Department'),
    queryAll<NamedRec>(qbo, 'TaxCode'), queryAll<NamedRec>(qbo, 'Vendor'),
  ]);
  return { accounts, classes, departments, taxCodes, vendors };
}

type Index = Map<string, Set<string>>;

function index(rows: NamedRec[], fields: Array<'Name' | 'FullyQualifiedName' | 'DisplayName'>, fold = false): Index {
  const out: Index = new Map();
  for (const r of rows) {
    for (const f of fields) {
      const raw = r[f];
      if (!raw) continue;
      const key = fold ? raw.toLowerCase() : raw;
      (out.get(key) ?? out.set(key, new Set()).get(key)!).add(r.Id);
    }
  }
  return out;
}

export class QboRefs {
  private readonly accountIdx: Index;
  private readonly classIdx: Index;
  private readonly departmentIdx: Index;
  private readonly taxIdx: Index;
  private readonly vendorIdx: Index;
  private readonly byId: Map<string, AccountRec>;

  constructor(data: RefData) {
    this.accountIdx = index(data.accounts, ['FullyQualifiedName', 'Name']);
    this.classIdx = index(data.classes, ['Name']);
    this.departmentIdx = index(data.departments, ['FullyQualifiedName', 'Name']);
    this.taxIdx = index(data.taxCodes, ['Name']);
    // QuickBooks keeps a vendor's name in DisplayName (the poster looked in "Name", which a vendor does not have), and does
    // not allow two vendors whose names differ only in capitals, so a vendor is found ignoring case.
    this.vendorIdx = index(data.vendors, ['DisplayName'], true);
    this.byId = new Map(data.accounts.map(a => [a.Id, a]));
  }

  private one(idx: Index, entity: string, name: string): string {
    const ids = idx.get(name);
    if (!ids || ids.size === 0) throw new Unpostable(`${entity} "${name}" not found in QuickBooks`);
    if (ids.size > 1) throw new Unpostable(`${entity} "${name}" is ambiguous in QuickBooks`);
    return [...ids][0]!;
  }

  account(name: string): string { return this.one(this.accountIdx, 'Account', name); }
  klass(name: string): string { return this.one(this.classIdx, 'Class', name); }
  /** A location. */
  department(name: string): string { return this.one(this.departmentIdx, 'Location', name); }
  taxCode(name: string): string { return this.one(this.taxIdx, 'TaxCode', name); }

  /** The account a name picks out, or undefined when it is missing or ambiguous (account() then says which). */
  accountInfo(name: string): AccountRec | undefined {
    const ids = this.accountIdx.get(name);
    return ids && ids.size === 1 ? this.byId.get([...ids][0]!) : undefined;
  }

  /** The id of an existing vendor, or null. Looking never writes: a missing vendor is created only when posting. */
  vendor(name: string): string | null {
    const ids = this.vendorIdx.get(name.toLowerCase());
    return ids && ids.size > 0 ? [...ids][0]! : null;
  }
}
