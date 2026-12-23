/** "Build a factory / store": type and city pickers, cost preview against cash, and the command. */
import { useState, type ReactElement } from 'react';
import { ZERO_MONEY, type CityId, type CommandInput, type CompanyId } from '@nepo/sim';
import { nextDepreciationCharge } from '@nepo/sim/manufacturing';
import { Button, Money, Panel, Select, SelectField } from '../components/index.js';
import { useSelector } from '../sim/hooks.js';
import { usePlayerCash, usePlayerId } from '../sim/queries-hooks.js';
import { CommandStatus, useCommand } from './useCommand.js';

export interface BuildOption<Id extends string> {
  id: Id;
  name: string;
  buildCost: number;
  constructionTicks: number;
  dailyOperatingCost: number;
  usefulLifeMonths: number;
  specs: { label: string; value: string }[];
}

export function BuildForm<Id extends string>(props: {
  title: string;
  typeLabel: string;
  options: readonly BuildOption<Id>[];
  command: (player: CompanyId, type: Id, city: CityId) => CommandInput;
  done: string;
}): ReactElement {
  const player = usePlayerId();
  const cash = usePlayerCash();
  const content = useSelector((v) => v.world.scenario.content);
  const cities = Object.values(content.cities).sort((a, b) => a.name.localeCompare(b.name));
  const [type, setType] = useState<Id | ''>('');
  const [city, setCity] = useState<string>('');
  const command = useCommand();
  const option = props.options.find((o) => o.id === type) ?? props.options[0];
  const cityId = cities.find((c) => c.id === city)?.id ?? cities[0]?.id;
  const short = option !== undefined && cash !== null && option.buildCost > cash;

  return (
    <Panel title={props.title}>
      {option === undefined || cityId === undefined ? (
        <p className="note">Nothing can be built in this scenario.</p>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (player !== null) command.send(props.command(player, option.id, cityId));
          }}
        >
          <SelectField label={props.typeLabel}>
            {(id) => (
              <Select
                id={id}
                value={option.id}
                options={props.options.map((o) => ({ value: o.id, label: o.name }))}
                onChange={(v) => {
                  setType(v);
                }}
              />
            )}
          </SelectField>
          <SelectField label="City">
            {(id) => (
              <Select
                id={id}
                value={cityId}
                options={cities.map((c) => ({ value: c.id, label: c.name }))}
                onChange={setCity}
              />
            )}
          </SelectField>
          <dl className="kv kv-tight">
            <dt>Build cost</dt>
            <dd>
              <Money value={option.buildCost} />
            </dd>
            <dt>Construction</dt>
            <dd className="num">{option.constructionTicks} days</dd>
            <dt>Daily operating cost</dt>
            <dd>
              <Money value={option.dailyOperatingCost} />
            </dd>
            <dt>Depreciation per month</dt>
            <dd>
              <Money
                value={nextDepreciationCharge(
                  option.buildCost as typeof ZERO_MONEY,
                  option.usefulLifeMonths,
                  ZERO_MONEY,
                )}
              />
            </dd>
            {option.specs.map((s) => (
              <div key={s.label} className="kv-row">
                <dt>{s.label}</dt>
                <dd className="num">{s.value}</dd>
              </div>
            ))}
            {cash !== null && (
              <>
                <dt>Cash after ordering</dt>
                <dd>
                  <Money value={cash - option.buildCost} />
                </dd>
              </>
            )}
          </dl>
          {short && <p className="form-status neg">Not enough cash. A bank loan could cover it.</p>}
          <Button type="submit" variant="primary" disabled={player === null || short}>
            Order construction
          </Button>
          <CommandStatus command={command} done={props.done} />
        </form>
      )}
    </Panel>
  );
}
