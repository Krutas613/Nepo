import { useMemo, useState, type ReactElement } from 'react';
import { calendarFromTick, type MarketId, type ProductId } from '@nepo/sim';
import { LineChart, Money, Panel, Select } from '../components/index.js';
import { formatDate, formatMoney, formatPercent, formatQty } from '../format/index.js';
import { useGameStore, useSelector } from '../sim/hooks.js';
import { productName } from '../sim/ops.js';
import { commodityPriceKey, marketPriceKey } from '../sim/store.js';

function PriceChart(props: { seriesKey: string; baseline: number; label: string }): ReactElement {
  const store = useGameStore();
  const tick = useSelector((v) => v.tick);
  const gameId = useSelector((v) => v.gameId);
  const epoch = useSelector((v) => v.world.state.epochYear);
  const points = useMemo(
    () => store.priceHistory(props.seriesKey).map((p) => ({ x: p.tick, y: p.value })),
    [store, props.seriesKey, tick, gameId],
  );
  return (
    <LineChart
      aria-label={props.label}
      height={220}
      points={points}
      baseline={{ y: props.baseline, label: `base ${formatMoney(props.baseline)}` }}
      formatY={(y) => formatMoney(y)}
      formatX={(x) => formatDate(calendarFromTick(Math.max(0, Math.round(x)), epoch))}
    />
  );
}

export function Market(): ReactElement {
  useSelector((v) => v.version);
  const world = useSelector((v) => v.world);
  const content = world.scenario.content;
  const state = world.state;
  const [marketPick, setMarketPick] = useState('');
  const [productPick, setProductPick] = useState('');

  const marketIds = Object.keys(state.economy.markets).sort() as MarketId[];
  const marketId = marketIds.find((m) => m === marketPick) ?? marketIds[0];
  const market = marketId === undefined ? undefined : state.economy.markets[marketId];
  const productIds = Object.keys(market?.products ?? {}).sort() as ProductId[];
  const productId = productIds.find((p) => p === productPick) ?? productIds[0];
  const commodities = Object.keys(state.economy.commodities).sort() as ProductId[];

  return (
    <div className="view">
      <Panel
        title={
          marketId === undefined
            ? 'Consumer markets'
            : (content.markets[marketId]?.name ?? marketId)
        }
        actions={
          marketIds.length > 1 ? (
            <Select
              aria-label="Market"
              value={marketId ?? ''}
              options={marketIds.map((m) => ({
                value: m,
                label: content.markets[m]?.name ?? m,
              }))}
              onChange={setMarketPick}
            />
          ) : undefined
        }
      >
        {market === undefined || marketId === undefined ? (
          <p className="note">This scenario has no consumer market.</p>
        ) : (
          <div className="table-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Reference price</th>
                  <th>Price level</th>
                  <th>Baseline demand</th>
                  <th>Buyers last day</th>
                  <th>Offered</th>
                  <th>Sold</th>
                </tr>
              </thead>
              <tbody>
                {productIds.map((id) => {
                  const pm = market.products[id];
                  if (pm === undefined) return null;
                  const baseline = content.markets[marketId]?.demand.find((d) => d.product === id);
                  return (
                    <tr
                      key={id}
                      className={id === productId ? 'is-picked' : undefined}
                      onClick={() => {
                        setProductPick(id);
                      }}
                    >
                      <td>{productName(content, id)}</td>
                      <td>
                        <Money value={pm.referencePrice} />
                      </td>
                      <td className="num">{formatPercent(pm.level, 0)}</td>
                      <td className="num">{formatQty(baseline?.baseDailyDemand ?? 0)} / day</td>
                      <td className="num">{formatQty(pm.demandToday)}</td>
                      <td className="num">{formatQty(Math.round(pm.offeredToday))}</td>
                      <td className="num">{formatQty(pm.soldToday)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="note">
              The reference price rises while buyers go unserved and falls when supply exceeds
              demand. Price level 100% is the product&apos;s base price.
            </p>
          </div>
        )}
      </Panel>

      <div className="grid-2">
        {marketId !== undefined && productId !== undefined && (
          <Panel title={`${productName(content, productId)}: reference price`}>
            <PriceChart
              seriesKey={marketPriceKey(marketId, productId)}
              baseline={Math.round(
                (content.products[productId]?.basePrice ?? 0) *
                  (content.markets[marketId]?.demand.find((d) => d.product === productId)
                    ?.priceFactor ?? 1),
              )}
              label={`Reference price of ${productName(content, productId)} over time`}
            />
          </Panel>
        )}
        {commodities.map((id) => {
          const commodity = state.economy.commodities[id];
          if (commodity === undefined) return null;
          const unit = content.products[id]?.unit ?? 'unit';
          return (
            <Panel
              key={id}
              title={`${productName(content, id)}: supplier price`}
              actions={
                <span>
                  <Money value={commodity.unitPrice} /> / {unit}
                  <span className="muted">
                    , {formatQty(commodity.purchasedToday, unit)} bought last day
                  </span>
                </span>
              }
            >
              <PriceChart
                seriesKey={commodityPriceKey(id)}
                baseline={content.products[id]?.basePrice ?? 0}
                label={`Supplier price of ${productName(content, id)} over time`}
              />
            </Panel>
          );
        })}
      </div>
    </div>
  );
}
