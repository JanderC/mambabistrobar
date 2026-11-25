'use client';

/**
 * Impresora térmica de comandas (ESC/POS) por Web Serial, igual que en Maracumango.
 *
 *  - Funciona en Chrome o Edge de computador (Windows). La impresora se empareja primero por Bluetooth
 *    en Windows (eso crea un puerto COM) o se conecta por USB; aquí se elige ese puerto una sola vez.
 *  - Cada pantalla decide si imprime (se guarda en este navegador): normalmente el computador de la barra
 *    imprime lo de cocina para pasárselo, o el de la cocina imprime lo suyo.
 *  - El servidor reparte los pedidos: el que «reclama» un pedido lo marca impreso, así nunca sale doble.
 */

export type Estacion = 'cocina' | 'barra';

/** Una impresora conectada a ESTE computador (puede haber varias: una para la barra y otra para la cocina) */
export type Impresora = {
  id: string;
  nombre: string;
  /** Posición del puerto entre los autorizados en este navegador (0 = el primero que se vinculó) */
  puerto: number;
  /** Qué comandas saca: lo de cocina, lo de barra (licores) o ambas */
  estaciones: Estacion[];
  /** Saca también los tickets del cliente y los cierres de caja */
  tickets: boolean;
  baudios: number;
  columnas: number;
};

export type ConfigImpresora = {
  /** Imprimir solas las comandas nuevas en este computador */
  auto: boolean;
  /** Imprimir el ticket del cliente apenas se cobra (en esta computadora) */
  ticketAlCobrar: boolean;
  impresoras: Impresora[];
};

export type ItemTicket = {
  id: number; cuenta_id: number; cuenta: string; tipo: string; nombre_cliente: string | null; puesto: number | null;
  mesa_numero: number | null; mesa_tipo: string | null; zona: string | null; mesonero: string | null;
  nombre: string; presentacion: string | null; cantidad: number; asiento: number | null; notas: string | null;
  estacion: string; ronda: number; creado_en: string; modificadores: { tipo: 'sin' | 'adicional' | 'seleccion' | 'porcion'; nombre: string; cantidad: number }[];
};

const CLAVE = 'mamba_impresora';
// Valores de la JALPOS / JAL-880L (Bluetooth, 80 mm), la misma de Maracumango
export const nuevaImpresora = (n: number, p: Partial<Impresora> = {}): Impresora => ({
  id: `imp-${Date.now().toString(36)}-${n}`, nombre: `Impresora ${n}`, puerto: n - 1, estaciones: ['cocina', 'barra'], tickets: n === 1, baudios: 9600, columnas: 42, ...p,
});
const POR_DEFECTO: ConfigImpresora = { auto: false, ticketAlCobrar: false, impresoras: [] };
export const EVENTO_CONFIG = 'mamba-impresora';

export function leerConfig(): ConfigImpresora {
  try {
    const g = JSON.parse(localStorage.getItem(CLAVE) ?? '{}');
    // Configuración vieja (una sola impresora): se convierte en la impresora 1
    if (!Array.isArray(g.impresoras) && (g.estaciones || g.baudios))
      g.impresoras = [nuevaImpresora(1, { estaciones: g.estaciones ?? ['cocina'], baudios: g.baudios ?? 9600, columnas: g.columnas ?? 42, tickets: true })];
    return { ...POR_DEFECTO, auto: !!g.auto, ticketAlCobrar: !!g.ticketAlCobrar, impresoras: g.impresoras ?? [] };
  } catch {
    return POR_DEFECTO;
  }
}
export function guardarConfig(c: ConfigImpresora) {
  try {
    localStorage.setItem(CLAVE, JSON.stringify(c));
  } catch {}
  window.dispatchEvent(new Event(EVENTO_CONFIG));
}

/** La impresora que saca las comandas de esa estación (la primera que la tenga) */
export const impresoraPara = (estacion: string, c = leerConfig()) => c.impresoras.find((i) => i.estaciones.includes(estacion as Estacion)) ?? null;
/** La que saca tickets del cliente y cierres; si ninguna está marcada, la primera */
export const impresoraTickets = (c = leerConfig()) => c.impresoras.find((i) => i.tickets) ?? c.impresoras[0] ?? null;
const columnasDefecto = () => impresoraTickets()?.columnas ?? 42;

// ---------------------------------------------------------------------- Puertos serie
/* eslint-disable @typescript-eslint/no-explicit-any */
const serial = (): any => (typeof navigator !== 'undefined' ? (navigator as any).serial : undefined);
export const soportaImpresora = () => !!serial();

/** Velocidad con la que quedó abierto cada puerto */
const abiertos = new WeakMap<any, number>();

/** Los puertos que este navegador ya tiene autorizados, en orden de vinculación */
export async function puertosAutorizados(): Promise<any[]> {
  if (!serial()) return [];
  try {
    return await serial().getPorts();
  } catch {
    return [];
  }
}

/** Descripción corta de un puerto para elegirlo (Bluetooth / USB) */
export function describirPuerto(p: any, k: number): string {
  const info = p?.getInfo?.() ?? {};
  if (info.bluetoothServiceClassId) return `Puerto ${k + 1} · Bluetooth`;
  if (info.usbVendorId) return `Puerto ${k + 1} · USB`;
  return `Puerto ${k + 1}`;
}

/** Abre el selector del navegador (necesita un toque del usuario). Devuelve la posición del puerto elegido. */
export async function vincularPuerto(): Promise<number | null> {
  if (!serial()) return null;
  try {
    const nuevo = await serial().requestPort();
    const lista = await puertosAutorizados();
    const k = lista.indexOf(nuevo);
    return k >= 0 ? k : Math.max(0, lista.length - 1);
  } catch {
    return null; // cerró el selector sin elegir
  }
}

/** ¿Esta impresora tiene su puerto autorizado en este navegador? */
export async function puertoDe(imp: Pick<Impresora, 'puerto'> | null): Promise<any> {
  if (!imp) return null;
  return (await puertosAutorizados())[imp.puerto] ?? null;
}

/** Compatibilidad: hay al menos una impresora lista en este computador */
export async function puertoAutorizado(): Promise<any> {
  return puertoDe(impresoraTickets());
}

/** Quita el permiso de un puerto en este navegador; las demás impresoras se reacomodan */
export async function olvidarPuerto(indice: number) {
  const p = (await puertosAutorizados())[indice];
  try {
    await p?.close?.();
  } catch {}
  try {
    await p?.forget?.();
  } catch {}
  const c = leerConfig();
  guardarConfig({ ...c, impresoras: c.impresoras.map((i) => (i.puerto > indice ? { ...i, puerto: i.puerto - 1 } : i)) });
}

async function escribir(p: any, bytes: Uint8Array, baudios: number) {
  // Si cambiaron la velocidad en la configuración, se reabre el puerto con la nueva
  if (p.writable && abiertos.get(p) !== baudios) await p.close().catch(() => {});
  if (!p.writable) {
    await p.open({ baudRate: baudios });
    abiertos.set(p, baudios);
  }
  const w = p.writable.getWriter();
  try {
    await w.write(bytes);
  } finally {
    w.releaseLock();
  }
}

/** Envía a una impresora (por defecto, la de tickets); si la conexión Bluetooth se cayó, cierra, reabre y reintenta una vez */
export async function enviarAImpresora(bytes: Uint8Array, imp: Impresora | null = impresoraTickets()): Promise<boolean> {
  const p = await puertoDe(imp);
  if (!p || !imp) return false;
  try {
    await escribir(p, bytes, imp.baudios);
    return true;
  } catch {
    try {
      await p.close?.();
    } catch {}
    try {
      await escribir(p, bytes, imp.baudios);
      return true;
    } catch (e) {
      console.error('[impresora]', imp.nombre, e);
      return false;
    }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------- Ticket ESC/POS
const ESC = 0x1b, GS = 0x1d;

/** Las térmicas baratas no traen UTF-8: se imprimen sin tildes para que no salgan símbolos raros */
const plano = (s: string) => s.replace(/·/g, '-').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e\n]/g, '');

function partir(texto: string, ancho: number, sangria = ''): string[] {
  const out: string[] = [];
  let linea = '';
  for (const palabra of plano(texto).split(/\s+/).filter(Boolean)) {
    const candidata = linea ? `${linea} ${palabra}` : palabra;
    if (candidata.length > ancho && linea) {
      out.push(linea);
      linea = sangria + palabra;
    } else linea = candidata;
  }
  if (linea) out.push(linea);
  return out;
}

export const lugarTicket = (p: Pick<ItemTicket, 'mesa_tipo' | 'tipo' | 'mesa_numero' | 'puesto'>) =>
  p.mesa_tipo === 'barra' || (p.tipo === 'barra' && !p.mesa_numero) ? `BARRA${p.puesto ? ` ${p.puesto}` : ''}` : p.tipo === 'llevar' ? 'PARA LLEVAR' : `MESA ${p.mesa_numero}`;

class Ticket {
  private b: number[] = [];
  constructor(private columnas: number) {
    this.raw(ESC, 0x40);
  }
  raw(...x: number[]) { this.b.push(...x); return this; }
  txt(s: string) { for (const ch of plano(s)) this.b.push(ch.charCodeAt(0)); return this; }
  ln(s = '') { return this.txt(`${s}\n`); }
  centro() { return this.raw(ESC, 0x61, 1); }
  izq() { return this.raw(ESC, 0x61, 0); }
  /** 0 normal · 0x08 negrita · 0x10 doble alto · 0x30 doble alto y ancho */
  modo(m: number) { return this.raw(ESC, 0x21, m); }
  raya(c = '-') { return this.modo(0).ln(c.repeat(this.columnas)); }
  bytes() { this.ln('\n\n\n').raw(GS, 0x56, 0x42, 0x00); return new Uint8Array(this.b); }
}

/** Una comanda = lo que salió junto (misma cuenta, ronda y estación) */
export function ticketComanda(items: ItemTicket[], { reimpresion = false, columnas = columnasDefecto() } = {}): Uint8Array {
  const p = items[0];
  const t = new Ticket(columnas);
  const hora = new Date(p.creado_en).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });

  t.centro().modo(0x08).ln(`*** ${p.estacion.toUpperCase()} ***${reimpresion ? ' (REIMPRESION)' : ''}`);
  t.modo(0x30).ln(lugarTicket(p));
  if (p.nombre_cliente) t.modo(0x10).ln(p.nombre_cliente.slice(0, columnas));
  t.modo(0).ln(`${hora} - ${p.cuenta} - ronda ${p.ronda}`);
  t.ln(`Mesero: ${p.mesonero ?? "-"}${p.zona ? ` - ${p.zona}` : ""}`);
  t.raya('=').izq();

  for (const i of items) {
    const nombre = `${i.cantidad} x ${i.nombre}${i.presentacion ? ` (${i.presentacion})` : ''}`;
    t.modo(0x18); // doble alto + negrita: se lee desde lejos sin perder ancho
    partir(nombre, columnas, '    ').forEach((l) => t.ln(l));
    t.modo(0x08);
    if (i.asiento) t.ln(`    Puesto ${i.asiento}`);
    for (const m of i.modificadores) {
      const linea = m.tipo === 'sin' ? `    SIN ${m.nombre.toUpperCase()}` : m.tipo === 'porcion' ? `    >> ${m.nombre.toUpperCase()}` : m.tipo === 'adicional' ? `    + ${m.cantidad > 1 ? `${m.cantidad} x ` : ''}${m.nombre}` : `    ${m.cantidad} x ${m.nombre}`;
      partir(linea, columnas, '      ').forEach((l) => t.ln(l));
    }
    if (i.notas) partir(`    >> ${i.notas}`, columnas, '       ').forEach((l) => t.ln(l));
    t.modo(0).ln();
  }
  t.raya('=');
  t.centro().ln(`${items.reduce((s, i) => s + i.cantidad, 0)} producto(s)`);
  return t.bytes();
}

export function ticketPrueba(imp?: Impresora | null): Uint8Array {
  const columnas = imp?.columnas ?? columnasDefecto();
  const t = new Ticket(columnas);
  t.centro().modo(0x30).ln('MAMBA').modo(0).ln('Bistro Bar').raya();
  t.modo(0x18).ln(imp ? plano(imp.nombre).toUpperCase() : 'Impresora lista').modo(0).ln(new Date().toLocaleString('es-CO'));
  t.raya();
  if (imp) {
    t.ln(imp.estaciones.length ? `Comandas de: ${imp.estaciones.join(' y ').toUpperCase()}` : 'No saca comandas');
    if (imp.tickets) t.ln('Tickets del cliente y cierres');
  } else t.ln('Aqui saldran las comandas.');
  return t.bytes();
}

// ---------------------------------------------------------------------- Ticket del cliente y cierre de caja
/** Texto a la izquierda y monto a la derecha en una línea */
function fila(izq: string, der: string, columnas: number) {
  const a = plano(izq), b = plano(der);
  const espacio = columnas - a.length - b.length;
  return espacio >= 1 ? a + ' '.repeat(espacio) + b : `${a.slice(0, Math.max(0, columnas - b.length - 1))} ${b}`;
}
const fechaTicket = () => new Date().toLocaleString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export type DatosTicketVenta = {
  numero: string; lugar: string; cliente: string | null; atendio?: string | null;
  lineas: { cantidad: number; nombre: string; monto: string }[];
  subtotal: string; servicio?: string | null; descuento?: string | null; total: string;
  pagos: { metodo: string; monto: string }[]; vuelto?: string | null; equivalentes?: string | null; titulo?: string;
};

/** Ticket para el cliente: lo que consumió, total, cómo pagó y el vuelto */
export function ticketVenta(d: DatosTicketVenta, columnas = columnasDefecto()): Uint8Array {
  const t = new Ticket(columnas);
  t.centro().modo(0x30).ln('MAMBA').modo(0x08).ln('BISTRO BAR 2.0').modo(0);
  t.ln(fechaTicket());
  t.modo(0x08).ln(`${d.titulo ?? 'TICKET'} ${d.numero}`).modo(0).ln(`${d.lugar}${d.cliente ? ` - ${d.cliente}` : ''}`);
  if (d.atendio) t.ln(`Atendio: ${d.atendio}`);
  t.raya().izq();
  for (const l of d.lineas) {
    const nombre = `${l.cantidad} x ${l.nombre}`;
    const partes = partir(nombre, columnas - l.monto.length - 1, '    ');
    partes.forEach((p, k) => t.ln(k === 0 ? fila(p, l.monto, columnas) : p));
  }
  t.raya();
  if (d.servicio || d.descuento) {
    t.ln(fila('Subtotal', d.subtotal, columnas));
    if (d.servicio) t.ln(fila('Servicio', d.servicio, columnas));
    if (d.descuento) t.ln(fila('Descuento', `-${d.descuento}`, columnas));
  }
  t.modo(0x18).ln(fila('TOTAL', d.total, columnas)).modo(0);
  if (d.equivalentes) t.ln(fila('', d.equivalentes, columnas));
  if (d.pagos.length) {
    t.raya();
    for (const p of d.pagos) t.ln(fila(`Pago ${p.metodo}`, p.monto, columnas));
    if (d.vuelto) t.modo(0x08).ln(fila('VUELTO', d.vuelto, columnas)).modo(0);
  }
  t.raya().centro().ln('Gracias por tu visita!').ln('@mambabistrobar');
  return t.bytes();
}

export type DatosTicketCierre = {
  caja: string; abrio: string; desde: string; hasta?: string | null; cerrada: boolean;
  monedas: { nombre: string; fondo: string; efectivo: string; vueltos: string; ingresos: string; egresos: string; esperado: string; contado?: string | null; diferencia?: string | null }[];
  porMetodo: { metodo: string; monto: string; pagos: number }[];
  cuentas: number; totalUsd: string;
};

/** Resumen del turno de caja (corte parcial o cierre) */
export function ticketCierre(d: DatosTicketCierre, columnas = columnasDefecto()): Uint8Array {
  const t = new Ticket(columnas);
  t.centro().modo(0x30).ln('MAMBA').modo(0x08).ln(d.cerrada ? `CIERRE DE ${d.caja.toUpperCase()}` : `CORTE PARCIAL ${d.caja.toUpperCase()}`).modo(0);
  t.raya().izq();
  t.ln(fila('Abrio', d.abrio, columnas)).ln(fila('Desde', d.desde, columnas));
  if (d.hasta) t.ln(fila('Hasta', d.hasta, columnas));
  t.ln(fila('Impreso', fechaTicket(), columnas)).ln(fila('Cuentas cobradas', String(d.cuentas), columnas)).ln(fila('Total (USD)', d.totalUsd, columnas));
  for (const m of d.monedas) {
    t.raya().modo(0x08).ln(m.nombre).modo(0);
    t.ln(fila('Fondo inicial', m.fondo, columnas)).ln(fila('+ Efectivo cobrado', m.efectivo, columnas));
    t.ln(fila('- Vueltos', m.vueltos, columnas)).ln(fila('+ Ingresos', m.ingresos, columnas)).ln(fila('- Egresos', m.egresos, columnas));
    t.modo(0x08).ln(fila('= Debe haber', m.esperado, columnas)).modo(0);
    if (m.contado != null) t.ln(fila('Contado', m.contado, columnas));
    if (m.diferencia != null) t.modo(0x08).ln(fila('Diferencia', m.diferencia, columnas)).modo(0);
  }
  if (d.porMetodo.length) {
    t.raya().modo(0x08).ln('POR METODO DE PAGO').modo(0);
    for (const p of d.porMetodo) t.ln(fila(`${p.metodo} (${p.pagos})`, p.monto, columnas));
  }
  t.raya().ln().ln('Firma: ______________________');
  return t.bytes();
}
