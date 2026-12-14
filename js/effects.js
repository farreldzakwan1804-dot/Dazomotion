// Efek per layer: layer.effects = [{ type, value }]. Hanya efek yang berbeda dari netral disimpan.
export const EFFECTS = [
  { type: 'blur', label: 'Blur (px)', min: 0, max: 100, step: 1, neutral: 0 },
  { type: 'brightness', label: 'Kecerahan (%)', min: 0, max: 300, step: 1, neutral: 100 },
  { type: 'contrast', label: 'Kontras (%)', min: 0, max: 300, step: 1, neutral: 100 },
  { type: 'saturation', label: 'Saturasi (%)', min: 0, max: 300, step: 1, neutral: 100 }
];

const byType = Object.fromEntries(EFFECTS.map(effect => [effect.type, effect]));

export function clampEffect(type, value) {
  const { min, max } = byType[type];
  return Math.min(max, Math.max(min, value));
}

export const isEffect = type => type in byType;

export function withEffect(list, type, value) {
  const next = clampEffect(type, value);
  const rest = list.filter(effect => effect.type !== type);
  return next === byType[type].neutral ? rest : [...rest, { type, value: next }];
}

export function getEffectValue(layer, type) {
  return layer.effects.find(effect => effect.type === type)?.value ?? byType[type].neutral;
}

// values = { blur, brightness, contrast, saturation }; blur dikali skala kanvas karena filter tidak ikut transformasi.
export function filterOf(values, scale = 1) {
  const parts = [];
  if (values.blur > 0) parts.push(`blur(${values.blur * scale}px)`);
  for (const [type, name] of [['brightness', 'brightness'], ['contrast', 'contrast'], ['saturation', 'saturate']]) {
    if (values[type] !== byType[type].neutral) parts.push(`${name}(${values[type]}%)`);
  }
  return parts.join(' ') || 'none';
}

// Untuk file impor: buang tipe tak dikenal dan nilai netral.
export function sanitizeEffects(list) {
  if (!Array.isArray(list)) return [];
  return EFFECTS.flatMap(({ type, neutral }) => {
    const item = list.find(effect => effect?.type === type);
    const value = Number(item?.value);
    return Number.isFinite(value) && clampEffect(type, value) !== neutral
      ? [{ type, value: clampEffect(type, value) }] : [];
  });
}
