import { useState, type ReactElement } from 'react';
import type { ContentPack, Facility, FacilityId, WorldState } from '@nepo/sim';
import { unitCostOf } from '@nepo/sim/manufacturing';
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
import { formatQty } from '../format/index.js';
import { buildFacility, parseIntText, setProduction, setRecipe } from '../sim/commands.js';
import { useSelector } from '../sim/hooks.js';
import {
  batchesStarted,
  daysLeft,
  facilityName,
  facilitySettings,
  facilityStatus,
  outputUnits,
  playerFacilityIds,
  productName,
  wipValue,
} from '../sim/ops.js';
import { usePlayerId } from '../sim/queries-hooks.js';
import { arrayShallowEqual } from '../sim/selectors.js';
import { BuildForm } from './BuildForm.js';
import { productionFields } from './formState.js';
import { CommandStatus, useCommand } from './useCommand.js';

function tableColumns(content: ContentPack, state: WorldState): Column<FacilityId>[] {
  const get = (id: FacilityId): Facility | undefined => state.manufacturing.facilities[id];
  const num = (
    key: string,
    header: string,
    width: string,
    render: (f: Facility) => ReactElement | string,
  ): Column<FacilityId> => ({
    key,
    header,
    width,
    align: 'right',
    render: (id) => {
      const f = get(id);
      return f === undefined ? null : render(f);
    },
  });
  return [
    {
      key: 'name',
      header: 'Factory',
      width: 'minmax(130px, 1fr)',
      render: (id) => facilityName(content, state, id),
    },
    {
      key: 'status',
      header: 'Status',
      width: 'minmax(220px, 2fr)',
      render: (id) => {
        const f = get(id);
        if (f === undefined) return null;
        const status = facilityStatus(f, state.tick);
        return <span className={`status status-${status.tone}`}>{status.label}</span>;
      },
    },
    num('util', 'Utilisation', '120px', (f) => {
      const capacity = content.facilityTypes[f.typeId]?.capacity ?? 0;
      return f.status !== 'operating' || capacity === 0 ? (
        '—'
      ) : (
        <span className="num">{Math.round((100 * batchesStarted(f, state.tick)) / capacity)}%</span>
      );
    }),
    num('stock', 'Finished', '88px', (f) => <Qty value={outputUnits(f)} />),
    num('opex', 'Cost / day', '110px', (f) => (
      <Money value={content.facilityTypes[f.typeId]?.dailyOperatingCost ?? 0} />
    )),
  ];
}

function LotTable(props: {
  title: string;
  content: ContentPack;
  lots: Facility['inputs'];
}): ReactElement {
  const rows = Object.entries(props.lots).sort(([a], [b]) => a.localeCompare(b));
  return (
    <table className="mini">
      <caption>{props.title}</caption>
      <thead>
        <tr>
          <th>Product</th>
          <th>Quantity</th>
          <th>Unit cost</th>
          <th>Value</th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 && (
          <tr>
            <td colSpan={4} className="muted">
              Nothing yet
            </td>
          </tr>
        )}
        {rows.map(([productId, lot]) => {
          const cost = unitCostOf(lot);
          const product = props.content.products[productId as keyof ContentPack['products']];
          return (
            <tr key={productId}>
              <td>{productName(props.content, productId as never)}</td>
              <td className="num">{formatQty(lot.quantity, product?.unit)}</td>
              <td>{cost === null || lot.quantity === 0 ? '—' : <Money value={cost} />}</td>
              <td>
                <Money value={lot.value} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ProductionForm({ facilityId }: { facilityId: FacilityId }): ReactElement | null {
  const player = usePlayerId();
  const content = useSelector((v) => v.world.scenario.content);
  // What is in force plus what is queued, so a queued value can still be corrected.
  const current = useSelector((v) => {
    const f = v.world.state.manufacturing.facilities[facilityId];
    const s = facilitySettings(v.world.state, facilityId);
    return f === undefined || s === null
      ? null
      : `${f.typeId}|${s.recipeId ?? ''}|${String(s.targetBatches)}`;
  });
  const [recipeDraft, setRecipeDraft] = useState<string | null>(null);
  const [targetDraft, setTargetDraft] = useState<string | null>(null);
  const command = useCommand();
  if (current === null) return null;
  const [typeId = '', recipeNow = '', targetNow = '0'] = current.split('|');
  const type = content.facilityTypes[typeId as keyof ContentPack['facilityTypes']];
  if (type === undefined) return null;
  const recipes = Object.values(content.recipes).filter((r) => r.facilityType === type.id);
  const {
    recipe: recipeValue,
    target: targetText,
    idle,
  } = productionFields({
    recipeNow,
    targetNow,
    recipeDraft,
    targetDraft,
    capacity: type.capacity,
  });
  const target = parseIntText(targetText);
  const recipe = recipes.find((r) => r.id === recipeValue);
  const changed = recipeValue !== recipeNow || (target !== null && String(target) !== targetNow);

  const lines = (side: 'inputs' | 'outputs'): string =>
    recipe === undefined
      ? ''
      : recipe[side]
          .map(
            (l) => `${String(l.quantity)} ${content.products[l.product]?.unit ?? ''} ${l.product}`,
          )
          .join(' + ');

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (player === null || target === null) return;
        const inputs = [];
        if (recipeValue !== recipeNow) {
          inputs.push(setRecipe(player, facilityId, recipe?.id ?? null));
        }
        if (String(target) !== targetNow) {
          inputs.push(setProduction(player, facilityId, target));
        }
        command.send(...inputs);
        setRecipeDraft(null);
        setTargetDraft(null);
      }}
    >
      <SelectField label="Recipe">
        {(id) => (
          <Select
            id={id}
            value={recipeValue}
            options={[
              { value: '', label: 'None' },
              ...recipes.map((r) => ({ value: r.id, label: r.name })),
            ]}
            onChange={setRecipeDraft}
          />
        )}
      </SelectField>
      {recipe !== undefined && (
        <div className="field-hint">
          Per batch: {lines('inputs') === '' ? 'no inputs' : lines('inputs')} to {lines('outputs')},
          labour <Money value={recipe.laborCostPerBatch} />, {recipe.durationTicks} day
          {recipe.durationTicks === 1 ? '' : 's'}.
        </div>
      )}
      <TextField
        label="Production target (batches per day)"
        inputMode="numeric"
        value={targetText}
        invalid={target === null}
        onChange={setTargetDraft}
        hint={`Capacity ${formatQty(type.capacity)}. 0 switches production off.${
          idle && recipeValue === '' ? ' Choosing a recipe fills in full capacity.' : ''
        }`}
      />
      <Button type="submit" variant="primary" disabled={!changed || target === null}>
        Apply production settings
      </Button>
      <CommandStatus command={command} done="Production settings applied." />
    </form>
  );
}

function FacilityDetail({ facilityId }: { facilityId: FacilityId }): ReactElement | null {
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const state = world.state;
  const content = world.scenario.content;
  const facility = state.manufacturing.facilities[facilityId];
  if (facility === undefined) return null;
  const type = content.facilityTypes[facility.typeId];
  const status = facilityStatus(facility, state.tick);
  const wipBatches = facility.wip.reduce((n, b) => n + b.batches, 0);
  return (
    <Panel
      title={facilityName(content, state, facilityId)}
      actions={<span className={`status status-${status.tone}`}>{status.label}</span>}
    >
      <div className="detail">
        <div>
          <dl className="kv">
            {facility.status !== 'operating' && (
              <>
                <dt>Construction left</dt>
                <dd className="num">{daysLeft(facility, state.tick)} days</dd>
              </>
            )}
            <dt>Started last day</dt>
            <dd className="num">
              {batchesStarted(facility, state.tick)} of {type?.capacity ?? 0} batches
            </dd>
            <dt>Work in progress</dt>
            <dd className="num">
              {wipBatches} batches, <Money value={wipValue(facility)} />
            </dd>
            <dt>Finished storage</dt>
            <dd className="num">
              {formatQty(outputUnits(facility))} of {formatQty(type?.storageCapacity ?? 0)}
            </dd>
            <dt>Operating cost</dt>
            <dd>
              <Money value={type?.dailyOperatingCost ?? 0} /> / day
            </dd>
            <dt>Book value</dt>
            <dd>
              <Money value={facility.cost - facility.accumulatedDepreciation} />
            </dd>
          </dl>
          <LotTable title="Raw materials" content={content} lots={facility.inputs} />
          <LotTable title="Finished goods" content={content} lots={facility.outputs} />
        </div>
        <ProductionForm key={facilityId} facilityId={facilityId} />
      </div>
    </Panel>
  );
}

export function Factories(): ReactElement {
  const player = usePlayerId();
  const ids = useSelector((v) => playerFacilityIds(v.world.state, player), arrayShallowEqual);
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const content = world.scenario.content;
  const [picked, setPicked] = useState<string | null>(null);
  const selected = ids.find((id) => id === picked) ?? ids[0] ?? null;

  return (
    <div className="view view-split">
      <div className="view">
        <Panel title={`Factories (${String(ids.length)})`} flush>
          <DataTable
            aria-label="Factories"
            height={Math.min(320, 64 + Math.max(1, ids.length) * 28)}
            rows={ids}
            columns={tableColumns(content, world.state)}
            rowKey={(id) => id}
            selectedKey={selected}
            onRowClick={(id) => {
              setPicked(id);
            }}
            empty="No factories yet. Order one with the form."
          />
        </Panel>
        {selected !== null && <FacilityDetail facilityId={selected} />}
      </div>
      <BuildForm
        title="Build a factory"
        typeLabel="Factory type"
        options={Object.values(content.facilityTypes).map((t) => ({
          id: t.id,
          name: t.name,
          buildCost: t.buildCost,
          constructionTicks: t.constructionTicks,
          dailyOperatingCost: t.dailyOperatingCost,
          usefulLifeMonths: t.usefulLifeMonths,
          specs: [
            { label: 'Capacity', value: `${formatQty(t.capacity)} batches` },
            { label: 'Storage', value: `${formatQty(t.storageCapacity)} units` },
          ],
        }))}
        command={buildFacility}
        done="Factory ordered."
      />
    </div>
  );
}
