// DegenView's Pine scripts that Live Market Charts shipped before PT-06 (the 20 bundled indicators and
// the 9 demos), by the SHA-256 of their source, each with the original that replaced it and the ids
// of its styled outputs: DegenView's, then ours in the original, matched by kind and title. Made
// from both engines' style rows before pine.wasm was removed (F-01); it holds no DegenView code.
import type { DegenViewScript } from './types.ts';

export const DEGENVIEW_SCRIPTS: ReadonlyMap<string, DegenViewScript> = new Map<
  string,
  DegenViewScript
>([
  [
    'a2864a18d19ca21cedc3daebea1aa2089c2b39f954595900df6d59775799f58b',
    {
      original: { kind: 'bundled', id: 'ichimoku-cloud' },
      ids: [
        [13, 0],
        [14, 1],
        [16, 2],
        [18, 3],
        [21, 4],
      ],
    },
  ],
  [
    '690347793cf00371d88f2137b589546c69b55f35d9964432b0e384966f88d119',
    { original: { kind: 'bundled', id: 'parabolic-sar' }, ids: [[6, 0]] },
  ],
  [
    'f493d5395c92cc0e93b87acba416324e64e5085da6d3287bbe17d5e800e4afc0',
    {
      original: { kind: 'bundled', id: 'donchian-channels' },
      ids: [
        [6, 0],
        [7, 1],
        [8, 2],
        [10, 3],
      ],
    },
  ],
  [
    '7066b20872abe0d32d2373a0366950b79f9b9c2a574c59f8bd22dd871ab05147',
    {
      original: { kind: 'bundled', id: 'keltner-channels' },
      ids: [
        [8, 0],
        [9, 1],
        [10, 2],
        [12, 3],
      ],
    },
  ],
  [
    'a7d3bf2619ed5e1f1856986fc4398c93fe99d879bded6e3afeb175c486e436a3',
    {
      original: { kind: 'bundled', id: 'vwap' },
      ids: [
        [6, 0],
        [8, 1],
        [10, 2],
        [12, 3],
      ],
    },
  ],
  [
    'a8c53ce4b7ba7fb2bfa76b816767d325597e41d283837dfb0a258432db764d40',
    {
      original: { kind: 'bundled', id: 'moving-average-ribbon' },
      ids: [
        [12, 0],
        [15, 1],
        [18, 2],
        [21, 3],
        [24, 4],
        [27, 5],
      ],
    },
  ],
  [
    'fa1dec6e8e301d2be87f3ef8230ecee9e3c687952246796944f4243f3550cb71',
    {
      original: { kind: 'bundled', id: 'williams-fractals' },
      ids: [
        [6, 0],
        [8, 1],
      ],
    },
  ],
  [
    '791d2cb70525c5310f0817efd6e57ee3aa23a235ecfe2e489400f5f69cd52646',
    {
      original: { kind: 'bundled', id: 'linear-regression-bands' },
      ids: [
        [8, 0],
        [9, 1],
        [11, 2],
        [13, 3],
      ],
    },
  ],
  [
    '8c4736084a97e83f72e8d8a312aba455b6447f20daba27c55fedf2b73fd207ee',
    {
      original: { kind: 'bundled', id: 'macd' },
      ids: [
        [11, 1],
        [12, 2],
        [13, 3],
        [14, 0],
      ],
    },
  ],
  [
    '7da18bfcb8215391adee3beefcb3753872ec757022c4bc97a2e4f63cfde155b4',
    {
      original: { kind: 'bundled', id: 'stochastic' },
      ids: [
        [10, 4],
        [11, 5],
        [12, 0],
        [14, 1],
        [15, 2],
      ],
    },
  ],
  [
    '8ab37b1ff5d828360f2a7922ee3a0c65aaa42af6048166633913b77afc0cd377',
    {
      original: { kind: 'bundled', id: 'stochastic-rsi' },
      ids: [
        [11, 4],
        [12, 5],
        [13, 0],
        [15, 1],
        [16, 2],
      ],
    },
  ],
  [
    '1532b7b5b7b1597eeb81d8d3f60c56b21a7bc17ac869ac651e3adb07bde30c51',
    {
      original: { kind: 'bundled', id: 'cci' },
      ids: [
        [5, 4],
        [6, 0],
        [8, 1],
        [9, 2],
      ],
    },
  ],
  [
    '1f57b643863d7a4dff0c5d5e0f65e78e7e76b769144de4de99539f6fd617354c',
    {
      original: { kind: 'bundled', id: 'williams-r' },
      ids: [
        [4, 4],
        [5, 0],
        [7, 1],
        [8, 2],
      ],
    },
  ],
  [
    '55c66b87e25e0303d75cdf05fa602fa3828fcf6f6b95ec42e3526487c407d186',
    {
      original: { kind: 'bundled', id: 'adx-dmi' },
      ids: [
        [6, 0],
        [7, 1],
        [8, 2],
        [9, 3],
      ],
    },
  ],
  [
    '01fbdde1f9420034ccf456f81a39fdebcc7ee24587b4932dd3d8a6809c3efdc0',
    {
      original: { kind: 'bundled', id: 'aroon' },
      ids: [
        [5, 0],
        [6, 1],
        [8, 2],
        [10, 3],
      ],
    },
  ],
  [
    'a9349d000475a6de61292dbffe221fcb77ca71a315f49907c14906d973b89239',
    { original: { kind: 'bundled', id: 'atr' }, ids: [[6, 0]] },
  ],
  [
    'feeae6183a04613cdccac59fc3d1b5b8f4376d899bd7da55e60b86513f01a6ed',
    {
      original: { kind: 'bundled', id: 'obv' },
      ids: [
        [3, 0],
        [5, 1],
      ],
    },
  ],
  [
    '7bd6b747fe6da376011b71f16e7c4bb0f04f3fc09a07856b65d1b20dd3394422',
    {
      original: { kind: 'bundled', id: 'money-flow-index' },
      ids: [
        [6, 0],
        [7, 1],
        [9, 2],
        [10, 3],
      ],
    },
  ],
  [
    '361612be2e35d2b403d5268a4fadc408f3fd7edbd5e9cbd6c12cdaf6c650bd62',
    {
      original: { kind: 'bundled', id: 'chaikin-money-flow' },
      ids: [
        [7, 0],
        [8, 1],
      ],
    },
  ],
  [
    'bdb437986db21efae7a11f24373c07c1fd4f2c79ef1760e1c05247507b54b454',
    {
      original: { kind: 'bundled', id: 'awesome-oscillator' },
      ids: [
        [8, 1],
        [9, 0],
      ],
    },
  ],
  [
    '29c761f59ba12a67f89e0dacab45ed19df143e718209bce547103fa2854f74ab',
    {
      original: { kind: 'demo', name: 'Bollinger Squeeze' },
      ids: [
        [7, 1],
        [8, 0],
        [9, 2],
        [11, 3],
        [13, 4],
      ],
    },
  ],
  [
    '2d633e8863b647e286010ac04b4f6ced19e9958a02ad5861fe762461117cc0cd',
    {
      original: { kind: 'demo', name: 'EMA Cross Strategy' },
      ids: [
        [15, 0],
        [16, 1],
      ],
    },
  ],
  [
    '6d4fa7ac9e76a41268da46af4c7f1ccd731012a91248382db5829a72403bd0f6',
    {
      original: { kind: 'demo', name: 'EMA Cross' },
      ids: [
        [9, 0],
        [10, 1],
        [11, 2],
        [12, 3],
      ],
    },
  ],
  [
    'e4506d16177d665bb8414ead39130e7660b009f6c53f4e0a3923ff9a31a919d4',
    {
      original: { kind: 'demo', name: 'Higher Timeframe Trend' },
      ids: [
        [8, 0],
        [11, 1],
      ],
    },
  ],
  [
    'a4187c860048ff5c8d01ada1a13bd8ad4dd3b11015f4ea7f186d89ba7eba1819',
    {
      original: { kind: 'demo', name: 'MACD Histogram' },
      ids: [
        [14, 1],
        [15, 2],
        [16, 3],
        [17, 0],
      ],
    },
  ],
  [
    'c01b1cdc0a4a417f3d3bd38a293b69d0629793789a0768e1094178a7be712d4d',
    { original: { kind: 'demo', name: 'Pivot Levels' }, ids: [] },
  ],
  [
    '5c4c7e1b7d1519361c6856e569f6b65602c8fa01a8c2f5bfe41ae88b5d454df9',
    {
      original: { kind: 'demo', name: 'RSI Zones' },
      ids: [
        [7, 0],
        [8, 1],
        [9, 2],
        [10, 3],
        [13, 4],
      ],
    },
  ],
  [
    '425e069f9d4ba531505c1c1d0d25d38e26516d093c25ccc3492d6ca184aa546d',
    { original: { kind: 'demo', name: 'Stats Table' }, ids: [] },
  ],
  [
    '146f7587f39ffd5129eabdc46b3e13d23946a18b842094a8408e8630423323f3',
    {
      original: { kind: 'demo', name: 'Volume Spike Alert' },
      ids: [
        [6, 0],
        [7, 1],
      ],
    },
  ],
]);
