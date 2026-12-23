import { useState, type ReactElement } from 'react';
import type { CompanyId, ContentPack, ProductId, Store, StoreId, WorldState } from '@nepo/sim';
import { shelfUnitCost, shelfUnits, storeDayPreview } from '@nepo/sim/retail';
import { money } from '@nepo/sim';
import {
  Button,
  DataTable,
  Money,
  Panel,
  Qty,
  Select,
  SelectField,
  TextField,
  type Column,
} from '../components/index.js';
import { formatPercent, formatQty } from '../format/index.js';
import {
  buildStore,
  moneyText,
  parseIntText,
  parseMoneyText,
  setPrice,
  setRestockPolicy,
} from '../sim/commands.js';
import { useSelector } from '../sim/hooks.js';
import {
  dailyDemandAt,
  daysLeft,
  facilityName,
  killRatio,
  marketShortfalls,
  playerFacilityIds,
  playerStoreIds,
  productName,
  referencePriceOf,
  shelfSettings,
  storeName,
} from '../sim/ops.js';
import { usePlayerId } from '../sim/queries-hooks.js';
import { arrayShallowEqual } from '../sim/selectors.js';
import { BuildForm } from './BuildForm.js';
import { restockFields } from './formState.js';
import { CommandStatus, useCommand } from './useCommand.js';

/** Products this store may stock, plus any it already has a shelf for. */
function shelfProducts(content: ContentPack, store: Store): ProductId[] {
  const categories = content.storeFormats[store.formatId]?.categories ?? [];
  const ids = new Set<ProductId>(
    Object.values(content.products)
      .filter((p) => categories.includes(p.category))
      .map((p) => p.id),
  );
  for (const id of Object.keys(store.shelves)) ids.add(id as ProductId);
  return [...ids].sort();
}

/** "+12% vs ref" for a shelf price against the market reference. */
function PriceRatio(props: { price: number; reference: number; elasticity: number }): ReactElement {
  const ratio = props.price / props.reference;
  const tone = ratio >= killRatio(props.elasticity) ? 'neg' : ratio > 1.005 ? 'warn-text' : 'muted';
  return (
    <span className={`num ${tone}`}>
      {Math.abs(ratio - 1) < 0.005
        ? 'at market'
        : `${ratio > 1 ? '+' : ''}${formatPercent(ratio - 1, 0)}`}
    </span>
  );
}

function ShelfTable(props: {
  content: ContentPack;
  state: WorldState;
  store: Store;
}): ReactElement {
  const { content, state, store } = props;
  const lines = Object.entries(store.shelves).sort(([a], [b]) => a.localeCompare(b));
  const shortfalls = marketShortfalls(content, state, store.ownerId);
  return (
    <div className="table-scroll">
      <table className="mini">
        <thead>
          <tr>
            <th>Product</th>
            <th>Stock</th>
            <th>Unit cost</th>
            <th>Price</th>
            <th>Market ref.</th>
            <th>Vs ref.</th>
            <th>Sold last day</th>
            <th>Revenue</th>
            <th title="Buyers at this price who found the shelf empty on the last day">Unserved</th>
          </tr>
        </thead>
        <tbody>
          {lines.length === 0 && (
            <tr>
              <td colSpan={9} className="muted">
                The shelves are empty. Set a restock source below.
              </td>
            </tr>
          )}
          {lines.map(([key, line]) => {
            const productId = key as ProductId;
            const reference = referencePriceOf(state, store, productId);
            const price = line.price ?? reference;
            const cost = shelfUnitCost(line.lot);
            return (
              <tr key={productId}>
                <td>{productName(content, productId)}</td>
                <td className="num">{formatQty(line.lot.quantity)}</td>
                <td>{cost === null ? '—' : <Money value={cost} />}</td>
                <td>
                  {price === null ? '—' : <Money value={price} />}
                  {line.price === null && <div className="cell-note">follows market</div>}
                </td>
                <td>{reference === null ? '—' : <Money value={reference} />}</td>
                <td>
                  {price === null || reference === null ? (
                    '—'
                  ) : (
                    <PriceRatio
                      price={price}
                      reference={reference}
                      elasticity={content.products[productId]?.elasticity ?? 0}
                    />
                  )}
                </td>
                <td className="num">{formatQty(line.soldToday)}</td>
                <td>
                  <Money value={line.revenueToday} />
                </td>
                <td className="num">
                  {formatQty(
                    shortfalls.find(
                      (s) => s.marketId === store.marketId && s.productId === productId,
                    )?.byStore[store.id] ?? 0,
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PriceForm(props: { storeId: StoreId; productId: ProductId }): ReactElement | null {
  const { storeId, productId } = props;
  const player = usePlayerId();
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const content = world.scenario.content;
  const state = world.state;
  const [draft, setDraft] = useState<string | null>(null);
  const [followDraft, setFollowDraft] = useState<boolean | null>(null);
  const command = useCommand();
  const store = state.retail.stores[storeId];
  if (store === undefined) return null;
  const line = store.shelves[productId];
  const reference = referencePriceOf(state, store, productId);
  const settings = shelfSettings(state, storeId, productId);
  const current = settings?.price ?? null;
  const follow = followDraft ?? current === null;
  const text = draft ?? (current !== null ? moneyText(current) : '');
  const price = follow ? reference : parseMoneyText(text);
  const valid = follow || (price !== null && price >= 1);
  const demand =
    price === null || price < 1 ? null : dailyDemandAt(content, state, store, productId, price);
  const preview =
    line === undefined || demand === null || price === null || line.lot.quantity === 0
      ? null
      : storeDayPreview(line.lot, money(price), demand);
  // Shelves are usually empty at the end of a day, so also show what a restocked shelf sells.
  const shelfTarget = settings?.targetStock ?? 0;
  const fullShelf =
    preview !== null || demand === null || price === null || shelfTarget === 0
      ? null
      : Math.min(shelfTarget, demand);

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (player === null || !valid) return;
        command.send(setPrice(player, storeId, productId, follow ? null : price));
        setDraft(null);
        setFollowDraft(null);
      }}
    >
      <h3 className="form-title">Price</h3>
      <label className="check">
        <input
          type="checkbox"
          checked={follow}
          onChange={(e) => {
            setFollowDraft(e.target.checked);
          }}
        />
        Follow the market reference price
      </label>
      <TextField
        label="Your price per unit"
        prefix="$"
        value={follow ? (reference === null ? '' : moneyText(reference)) : text}
        disabled={follow}
        invalid={!valid && text !== ''}
        onChange={setDraft}
        hint={
          price !== null && reference !== null && price >= 1 ? (
            <>
              <PriceRatio
                price={price}
                reference={reference}
                elasticity={content.products[productId]?.elasticity ?? 0}
              />
              {demand !== null && `, about ${formatQty(demand)} buyers a day in this market.`}
              {preview !== null && (
                <>
                  {' '}
                  The stock on hand would sell {formatQty(preview.units)} for{' '}
                  <Money value={preview.revenue} />
                  {preview.marginPct === null
                    ? '.'
                    : ` at ${preview.marginPct.toFixed(0)}% gross margin.`}
                </>
              )}
              {fullShelf !== null && (
                <>
                  {' '}
                  A restocked shelf would sell up to {formatQty(fullShelf)} a day, about{' '}
                  <Money value={price * fullShelf} />.
                </>
              )}
            </>
          ) : (
            'Enter a price of at least $0.01.'
          )
        }
      />
      <Button type="submit" variant="primary" disabled={!valid}>
        Set price
      </Button>
      <CommandStatus command={command} done="Price set." />
    </form>
  );
}

function RestockForm(props: { storeId: StoreId; productId: ProductId }): ReactElement | null {
  const { storeId, productId } = props;
  const player = usePlayerId();
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const content = world.scenario.content;
  const state = world.state;
  const [sourceDraft, setSourceDraft] = useState<string | null>(null);
  const [targetDraft, setTargetDraft] = useState<string | null>(null);
  const command = useCommand();
  const store = state.retail.stores[storeId];
  if (store === undefined) return null;
  const format = content.storeFormats[store.formatId];
  const settings = shelfSettings(state, storeId, productId);
  // Same-city factories that can make the product.
  const sources = playerFacilityIds(state, player).filter((id) => {
    const f = state.manufacturing.facilities[id];
    return (
      f?.cityId === store.cityId &&
      Object.values(content.recipes).some(
        (r) => r.facilityType === f.typeId && r.outputs.some((o) => o.product === productId),
      )
    );
  });
  const {
    source,
    target: targetText,
    idle,
  } = restockFields({
    settings,
    sourceDraft,
    targetDraft,
    defaultSource: sources[0] ?? '',
    capacity: format?.shelfCapacity ?? 0,
  });
  const target = parseIntText(targetText);

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (player === null || target === null) return;
        const facility = sources.find((id) => id === source) ?? null;
        command.send(setRestockPolicy(player, storeId, productId, facility, target));
        setSourceDraft(null);
        setTargetDraft(null);
      }}
    >
      <h3 className="form-title">Restocking</h3>
      <SelectField label="Source factory">
        {(id) => (
          <Select
            id={id}
            value={source}
            options={[
              { value: '', label: 'Do not restock' },
              ...sources.map((f) => ({
                value: f,
                label: facilityName(content, state, f),
              })),
            ]}
            onChange={setSourceDraft}
          />
        )}
      </SelectField>
      {sources.length === 0 && (
        <div className="field-hint">No factory of yours in this city makes this product.</div>
      )}
      <TextField
        label="Keep the shelf stocked to"
        inputMode="numeric"
        suffix="units"
        value={targetText}
        invalid={target === null}
        onChange={setTargetDraft}
        hint={`Shelf capacity ${formatQty(format?.shelfCapacity ?? 0)} across all products. Restocks every morning.${
          idle && source === '' && sources.length > 0
            ? ' Choosing a source fills in a full shelf.'
            : ''
        }`}
      />
      <Button type="submit" variant="primary" disabled={target === null}>
        Set restocking
      </Button>
      <CommandStatus command={command} done="Restocking policy set." />
    </form>
  );
}

function StoreDetail({ storeId }: { storeId: StoreId }): ReactElement | null {
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const [picked, setPicked] = useState<string>('');
  const content = world.scenario.content;
  const state = world.state;
  const store = state.retail.stores[storeId];
  if (store === undefined) return null;
  const format = content.storeFormats[store.formatId];
  const products = shelfProducts(content, store);
  const productId = products.find((p) => p === picked) ?? products[0];
  return (
    <Panel
      title={storeName(content, state, storeId)}
      actions={
        <span className={`status status-${store.status === 'operating' ? 'ok' : 'wait'}`}>
          {store.status === 'operating'
            ? 'Open'
            : `Building, ${String(daysLeft(store, state.tick))} days left`}
        </span>
      }
    >
      <dl className="kv kv-inline">
        <dt>Shelves</dt>
        <dd className="num">
          {formatQty(shelfUnits(store))} of {formatQty(format?.shelfCapacity ?? 0)}
        </dd>
        <dt>Operating cost</dt>
        <dd>
          <Money value={format?.dailyOperatingCost ?? 0} /> / day
        </dd>
        <dt>Book value</dt>
        <dd>
          <Money value={store.cost - store.accumulatedDepreciation} />
        </dd>
      </dl>
      <ShelfTable content={content} state={state} store={store} />
      {productId !== undefined && (
        <>
          {products.length > 1 && (
            <div className="toolbar detail-pick">
              <Select
                aria-label="Product"
                value={productId}
                options={products.map((p) => ({
                  value: p,
                  label: productName(content, p),
                }))}
                onChange={setPicked}
              />
            </div>
          )}
          <div className="detail detail-forms">
            <RestockForm
              key={`r:${storeId}:${productId}`}
              storeId={storeId}
              productId={productId}
            />
            <PriceForm key={`p:${storeId}:${productId}`} storeId={storeId} productId={productId} />
          </div>
        </>
      )}
    </Panel>
  );
}

function tableColumns(
  content: ContentPack,
  state: WorldState,
  player: CompanyId | null,
): Column<StoreId>[] {
  const unserved = new Map<StoreId, number>();
  for (const shortfall of marketShortfalls(content, state, player)) {
    for (const [id, n] of Object.entries(shortfall.byStore) as [StoreId, number][]) {
      unserved.set(id, (unserved.get(id) ?? 0) + n);
    }
  }
  const num = (
    key: string,
    header: string,
    width: string,
    value: (s: Store) => ReactElement,
  ): Column<StoreId> => ({
    key,
    header,
    width,
    align: 'right',
    render: (id) => {
      const s = state.retail.stores[id];
      return s === undefined ? null : value(s);
    },
  });
  const sum = (s: Store, pick: (l: Store['shelves'][ProductId]) => number): number =>
    Object.values(s.shelves).reduce((n, l) => n + pick(l), 0);
  return [
    {
      key: 'name',
      header: 'Store',
      width: 'minmax(130px, 1fr)',
      render: (id) => storeName(content, state, id),
    },
    {
      key: 'status',
      header: 'Status',
      width: 'minmax(170px, 1.5fr)',
      render: (id) => {
        const s = state.retail.stores[id];
        if (s === undefined) return null;
        if (s.status !== 'operating') {
          return (
            <span className="status status-wait">
              Building, {daysLeft(s, state.tick)} days left
            </span>
          );
        }
        return shelfUnits(s) === 0 && sum(s, (l) => l.soldToday) === 0 ? (
          <span className="status status-warn">Open, shelves empty</span>
        ) : (
          <span className="status status-ok">Open</span>
        );
      },
    },
    num('stock', 'Stock', '80px', (s) => <Qty value={shelfUnits(s)} />),
    num('sold', 'Sold', '80px', (s) => <Qty value={sum(s, (l) => l.soldToday)} />),
    num('unserved', 'Unserved', '100px', (s) => <Qty value={unserved.get(s.id) ?? 0} />),
    num('rev', 'Revenue last day', '170px', (s) => <Money value={sum(s, (l) => l.revenueToday)} />),
  ];
}

export function Stores(): ReactElement {
  const player = usePlayerId();
  const ids = useSelector((v) => playerStoreIds(v.world.state, player), arrayShallowEqual);
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const content = world.scenario.content;
  const [picked, setPicked] = useState<string | null>(null);
  const selected = ids.find((id) => id === picked) ?? ids[0] ?? null;

  return (
    <div className="view view-split">
      <div className="view">
        <Panel title={`Stores (${String(ids.length)})`} flush>
          <DataTable
            aria-label="Stores"
            height={Math.min(320, 64 + Math.max(1, ids.length) * 28)}
            rows={ids}
            columns={tableColumns(content, world.state, player)}
            rowKey={(id) => id}
            selectedKey={selected}
            onRowClick={(id) => {
              setPicked(id);
            }}
            empty="No stores yet. Order one with the form."
          />
        </Panel>
        {selected !== null && <StoreDetail key={selected} storeId={selected} />}
      </div>
      <BuildForm
        title="Build a store"
        typeLabel="Store format"
        options={Object.values(content.storeFormats).map((f) => ({
          id: f.id,
          name: f.name,
          buildCost: f.buildCost,
          constructionTicks: f.constructionTicks,
          dailyOperatingCost: f.dailyOperatingCost,
          usefulLifeMonths: f.usefulLifeMonths,
          specs: [{ label: 'Shelf capacity', value: `${formatQty(f.shelfCapacity)} units` }],
        }))}
        command={buildStore}
        done="Store ordered."
      />
    </div>
  );
}
