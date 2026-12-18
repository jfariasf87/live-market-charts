// Generated from packages/indicators/pine/*.pine. Do not edit by hand.
import { SOURCE as accumulationDistribution } from './accumulation-distribution.ts';
import { SOURCE as adxDmi } from './adx-dmi.ts';
import { SOURCE as aroon } from './aroon.ts';
import { SOURCE as atr } from './atr.ts';
import { SOURCE as awesomeOscillator } from './awesome-oscillator.ts';
import { SOURCE as bigTrades } from './big-trades.ts';
import { SOURCE as bollinger } from './bollinger.ts';
import { SOURCE as cci } from './cci.ts';
import { SOURCE as chaikinMoneyFlow } from './chaikin-money-flow.ts';
import { SOURCE as chaikinOscillator } from './chaikin-oscillator.ts';
import { SOURCE as chandelierExit } from './chandelier-exit.ts';
import { SOURCE as divergence } from './divergence.ts';
import { SOURCE as donchianChannels } from './donchian-channels.ts';
import { SOURCE as ema } from './ema.ts';
import { SOURCE as ichimokuCloud } from './ichimoku-cloud.ts';
import { SOURCE as keltnerChannels } from './keltner-channels.ts';
import { SOURCE as linearRegressionBands } from './linear-regression-bands.ts';
import { SOURCE as liquidityHeatmap } from './liquidity-heatmap.ts';
import { SOURCE as macd } from './macd.ts';
import { SOURCE as marketStructure } from './market-structure.ts';
import { SOURCE as moneyFlowIndex } from './money-flow-index.ts';
import { SOURCE as movingAverage } from './moving-average.ts';
import { SOURCE as movingAverageRibbon } from './moving-average-ribbon.ts';
import { SOURCE as obv } from './obv.ts';
import { SOURCE as parabolicSar } from './parabolic-sar.ts';
import { SOURCE as pivotPoints } from './pivot-points.ts';
import { SOURCE as rateOfChange } from './rate-of-change.ts';
import { SOURCE as relativeStrength } from './relative-strength.ts';
import { SOURCE as relativeVolume } from './relative-volume.ts';
import { SOURCE as rsi } from './rsi.ts';
import { SOURCE as stochastic } from './stochastic.ts';
import { SOURCE as stochasticRsi } from './stochastic-rsi.ts';
import { SOURCE as supertrend } from './supertrend.ts';
import { SOURCE as trueStrengthIndex } from './true-strength-index.ts';
import { SOURCE as volatilitySqueeze } from './volatility-squeeze.ts';
import { SOURCE as volumeProfile } from './volume-profile.ts';
import { SOURCE as vwap } from './vwap.ts';
import { SOURCE as williamsAlligator } from './williams-alligator.ts';
import { SOURCE as williamsFractals } from './williams-fractals.ts';
import { SOURCE as williamsR } from './williams-r.ts';

/** Bundled Pine script sources keyed by stable indicator id. */
export const BUNDLED_SOURCES = {
  'accumulation-distribution': accumulationDistribution,
  'adx-dmi': adxDmi,
  aroon,
  atr,
  'awesome-oscillator': awesomeOscillator,
  'big-trades': bigTrades,
  bollinger,
  cci,
  'chaikin-money-flow': chaikinMoneyFlow,
  'chaikin-oscillator': chaikinOscillator,
  'chandelier-exit': chandelierExit,
  divergence,
  'donchian-channels': donchianChannels,
  ema,
  'ichimoku-cloud': ichimokuCloud,
  'keltner-channels': keltnerChannels,
  'linear-regression-bands': linearRegressionBands,
  'liquidity-heatmap': liquidityHeatmap,
  macd,
  'market-structure': marketStructure,
  'money-flow-index': moneyFlowIndex,
  'moving-average': movingAverage,
  'moving-average-ribbon': movingAverageRibbon,
  obv,
  'parabolic-sar': parabolicSar,
  'pivot-points': pivotPoints,
  'rate-of-change': rateOfChange,
  'relative-strength': relativeStrength,
  'relative-volume': relativeVolume,
  rsi,
  stochastic,
  'stochastic-rsi': stochasticRsi,
  supertrend,
  'true-strength-index': trueStrengthIndex,
  'volatility-squeeze': volatilitySqueeze,
  'volume-profile': volumeProfile,
  vwap,
  'williams-alligator': williamsAlligator,
  'williams-fractals': williamsFractals,
  'williams-r': williamsR,
} as const;

export type BundledSourceId = keyof typeof BUNDLED_SOURCES;
