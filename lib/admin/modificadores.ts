export type Modificador = { tipo: 'sin' | 'adicional' | 'seleccion' | 'porcion' | (string & {}); nombre: string; cantidad: number };

/** Cómo se lee un modificador en pantallas y tickets: «SIN cebolla», «+ 2× Queso», «↕ Tomate: 1 rodaja (menos)», «5 × Poker» */
export const textoMod = (m: Modificador, x = '×') =>
  m.tipo === 'sin' ? `SIN ${m.nombre}` : m.tipo === 'adicional' ? `+ ${m.cantidad > 1 ? `${m.cantidad}${x} ` : ''}${m.nombre}` : m.tipo === 'porcion' ? `↕ ${m.nombre}` : `${m.cantidad} ${x} ${m.nombre}`;

/** Color de cada tipo en pantalla */
export const claseMod = (m: Pick<Modificador, 'tipo'>) =>
  m.tipo === 'sin' ? 'font-bold text-red-300 uppercase' : m.tipo === 'adicional' ? 'font-medium text-venom' : m.tipo === 'porcion' ? 'font-semibold text-sky-200' : 'text-ivory/90';
