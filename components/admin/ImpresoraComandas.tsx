'use client';

import { ChefHat, Martini, Plus, Printer, Receipt, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adm } from '@/lib/admin/api';
import {
  type ConfigImpresora, EVENTO_CONFIG, type Estacion, type Impresora, type ItemTicket, describirPuerto, enviarAImpresora, guardarConfig, impresoraPara,
  leerConfig, lugarTicket, nuevaImpresora, olvidarPuerto, puertosAutorizados, soportaImpresora, ticketComanda, ticketPrueba, vincularPuerto,
} from '@/lib/admin/impresora';
import { agrupar } from '@/lib/admin/moneda';
import { useVivo } from '@/lib/admin/vivo';
import { Boton, Input, Interruptor, Modal, Select, useAvisos } from './ui';

function useConfigImpresora() {
  const [cfg, setCfg] = useState<ConfigImpresora | null>(null);
  useEffect(() => {
    const leer = () => setCfg(leerConfig());
    leer();
    window.addEventListener(EVENTO_CONFIG, leer);
    return () => window.removeEventListener(EVENTO_CONFIG, leer);
  }, []);
  return cfg;
}

/** Puertos autorizados en este navegador (se vuelven a leer cuando cambia la configuración) */
function usePuertos(dep: unknown) {
  const [n, setN] = useState<string[]>([]);
  const leer = useCallback(() => {
    puertosAutorizados().then((l) => setN(l.map((p, k) => describirPuerto(p, k)))).catch(() => {});
  }, []);
  useEffect(() => { leer(); }, [leer, dep]);
  return { puertos: n, releer: leer };
}

/** Estaciones que este computador imprime: las de sus impresoras con puerto vinculado */
async function estacionesActivas(c: ConfigImpresora) {
  const n = (await puertosAutorizados()).length;
  return [...new Set(c.impresoras.filter((i) => i.puerto < n).flatMap((i) => i.estaciones))];
}

/**
 * Vive en el Shell: si ESTE computador tiene impresoras con comandas, cada pedido nuevo sale por la
 * impresora de su estación (lo de cocina por la de cocina, los licores por la de barra) al instante,
 * y cada 20 s revisa por si se perdió alguno en un corte de red.
 */
export function ImpresionAutomatica() {
  const cfg = useConfigImpresora();
  const avisos = useAvisos();
  const ocupado = useRef(false);
  const otraVez = useRef(false);

  const procesar = useCallback(async () => {
    const c = leerConfig();
    if (!c.auto || !c.impresoras.length || !soportaImpresora()) return;
    if (ocupado.current) {
      otraVez.current = true;
      return;
    }
    ocupado.current = true;
    try {
      // Solo se reclama lo que tiene impresora lista: si no, quedaría marcado como impreso sin salir
      const estaciones = await estacionesActivas(c);
      if (!estaciones.length) return;
      const items = await adm<ItemTicket[]>('/comandas/imprimir', { method: 'POST', body: { estaciones } });
      const grupos = agrupar(items, (i) => `${i.cuenta_id}-${i.ronda}-${i.estacion}`);
      const fallidos: number[] = [];
      const caidas = new Set<string>();
      for (const [, grupo] of grupos) {
        const imp = impresoraPara(grupo[0].estacion, c);
        // Si esa impresora ya falló en esta vuelta, lo suyo vuelve a la cola sin intentar de nuevo
        if (!imp || caidas.has(imp.id) || !(await enviarAImpresora(ticketComanda(grupo, { columnas: imp.columnas }), imp))) {
          if (imp) caidas.add(imp.id);
          fallidos.push(...grupo.map((i) => i.id));
        }
      }
      if (fallidos.length) {
        await adm('/comandas/imprimir/liberar', { method: 'POST', body: { ids: fallidos } }).catch(() => {});
        const nombres = c.impresoras.filter((i) => caidas.has(i.id)).map((i) => i.nombre).join(' y ');
        avisos.error(new Error(`🖨️ No imprimió ${nombres || 'la comanda'}. Revisa que esté encendida; se reintenta sola.`));
      }
    } catch (e) {
      console.error('[impresion]', e);
    } finally {
      ocupado.current = false;
      if (otraVez.current) {
        otraVez.current = false;
        void procesar();
      }
    }
  }, [avisos]);

  useVivo((e) => {
    if (e.tipo === 'pedido' && !e.directo) void procesar();
    if (e.tipo === 'reconectado') void procesar();
  });

  useEffect(() => {
    if (!cfg?.auto) return;
    void procesar();
    const id = setInterval(procesar, 20_000);
    return () => clearInterval(id);
  }, [cfg?.auto, JSON.stringify(cfg?.impresoras), procesar]);

  return null;
}

/** Reimprime una comanda que ya está en pantalla (no la marca de nuevo), por la impresora de su estación */
export async function reimprimirComanda(items: ItemTicket[]) {
  if (!soportaImpresora()) throw new Error('Este navegador no puede imprimir directo. Usa Chrome o Edge en el computador.');
  const imp = impresoraPara(items[0].estacion) ?? leerConfig().impresoras[0] ?? null;
  if (!imp) throw new Error('Primero vincula la impresora (Configuración → Impresora).');
  if (!(await enviarAImpresora(ticketComanda(items, { reimpresion: true, columnas: imp.columnas }), imp)))
    throw new Error(`No imprimió ${imp.nombre}. Revisa que esté encendida y vinculada.`);
  return `🖨️ Reimpresa la comanda de ${lugarTicket(items[0]).toLowerCase()} en ${imp.nombre}`;
}

/**
 * Configuración de las impresoras de ESTE computador. Puede haber varias: por ejemplo «Barra» saca los
 * licores y los tickets, y «Cocina» saca la comida. Cada una se vincula a su puerto (Bluetooth o USB).
 * Se usa en Configuración → Impresora y en el botón 🖨️ de Barra, Comandas y Vender.
 */
export function PanelImpresora() {
  const cfg = useConfigImpresora();
  const avisos = useAvisos();
  const { puertos, releer } = usePuertos(cfg);
  const [probando, setProbando] = useState<string | null>(null);

  if (!cfg) return null;
  const guardar = (c: Partial<ConfigImpresora>) => guardarConfig({ ...cfg, ...c });
  const cambiarImp = (id: string, c: Partial<Impresora>) => guardar({ impresoras: cfg.impresoras.map((i) => (i.id === id ? { ...i, ...c } : i)) });
  const alternarEstacion = (imp: Impresora, e: Estacion, si: boolean) => {
    // Cada estación sale por UNA impresora: si se la doy a esta, se le quita a las demás
    const impresoras = cfg.impresoras.map((i) =>
      i.id === imp.id ? { ...i, estaciones: si ? [...new Set([...i.estaciones, e])] : i.estaciones.filter((x) => x !== e) } : si ? { ...i, estaciones: i.estaciones.filter((x) => x !== e) } : i);
    guardar({ impresoras });
  };
  const marcarTickets = (imp: Impresora) => guardar({ impresoras: cfg.impresoras.map((i) => ({ ...i, tickets: i.id === imp.id })) });

  const agregar = () => {
    const n = cfg.impresoras.length + 1;
    // La segunda suele ser la de cocina: se queda con lo de cocina y la primera con barra y tickets
    const imp = nuevaImpresora(n, n === 1 ? {} : { nombre: n === 2 ? 'Cocina' : `Impresora ${n}`, estaciones: n === 2 ? ['cocina'] : [], tickets: false, puerto: Math.min(n - 1, puertos.length) });
    const impresoras = n === 2
      ? [...cfg.impresoras.map((i) => ({ ...i, nombre: i.nombre === 'Impresora 1' ? 'Barra' : i.nombre, estaciones: i.estaciones.filter((e) => e !== 'cocina') })), imp]
      : [...cfg.impresoras, imp];
    guardar({ impresoras, auto: true });
  };
  const vincular = async (imp: Impresora) => {
    const k = await vincularPuerto();
    if (k == null) return;
    cambiarImp(imp.id, { puerto: k });
    releer();
    avisos.ok(`🔌 ${imp.nombre} vinculada (${describirPuerto(null, k)}). Imprime la prueba para confirmar que es esa.`);
  };
  const probar = async (imp: Impresora) => {
    setProbando(imp.id);
    const ok = await enviarAImpresora(ticketPrueba(imp), imp);
    setProbando(null);
    if (ok) avisos.ok(`🖨️ Prueba enviada a ${imp.nombre}. Si salió por la otra impresora, cambia el puerto.`);
    else avisos.error(new Error(`${imp.nombre} no imprimió. Revisa que esté encendida y emparejada, prueba otro puerto u otra velocidad.`));
  };
  const quitar = (imp: Impresora) => guardar({ impresoras: cfg.impresoras.filter((i) => i.id !== imp.id) });
  const desvincular = async (imp: Impresora) => {
    await olvidarPuerto(imp.puerto);
    releer();
    avisos.ok(`Puerto de ${imp.nombre} desvinculado de este computador`);
  };

  if (!soportaImpresora()) {
    return (
      <p className="rounded-xl border border-red-400/40 bg-red-500/10 p-3 text-sm text-red-200">
        Este navegador no puede imprimir directo. Abre el sistema en <b>Chrome o Edge</b> en el computador que tiene las impresoras (en teléfonos y tablets no funciona).
      </p>
    );
  }

  const sinCocina = cfg.impresoras.length > 0 && !cfg.impresoras.some((i) => i.estaciones.includes('cocina'));
  const sinBarra = cfg.impresoras.length > 0 && !cfg.impresoras.some((i) => i.estaciones.includes('barra'));

  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-1 rounded-2xl border border-gold/15 bg-gold/5 py-3 pr-3 pl-8 text-xs leading-relaxed text-smoke">
        <li>Enciende cada <b className="text-ivory">JALPOS</b> y en Windows ve a <b className="text-ivory">Configuración → Bluetooth y dispositivos → Agregar dispositivo → Bluetooth</b>. PIN: <b className="text-ivory">0000</b> o <b className="text-ivory">1234</b>. Por USB basta el cable.</li>
        <li>Windows crea un <b className="text-ivory">puerto COM</b> por impresora (ej. COM5 y COM7). Si una impresora crea dos, suele servir el de número más bajo.</li>
        <li>Aquí abajo agrega una impresora por cada una (ej. <b className="text-ivory">Barra</b> para licores y <b className="text-ivory">Cocina</b> para comida), toca <b className="text-ivory">Vincular</b> y elige su COM.</li>
        <li>Imprime la prueba de cada una: si salió por la otra, cambia el puerto en la lista.</li>
      </ol>

      {cfg.impresoras.map((imp) => {
        const lista = imp.puerto < puertos.length;
        return (
          <div key={imp.id} className={`rounded-2xl border-2 p-4 ${lista ? 'border-venom/30' : 'border-gold/15'}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Printer size={18} className={lista ? 'text-venom' : 'text-smoke'} />
              <div className="w-40"><Input value={imp.nombre} onChange={(e) => cambiarImp(imp.id, { nombre: e.target.value })} className="!h-9 font-semibold" /></div>
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${lista ? 'bg-venom/15 text-venom' : 'bg-white/5 text-smoke'}`}>
                <span className={`h-2 w-2 rounded-full ${lista ? 'bg-venom' : 'bg-smoke'}`} /> {lista ? 'Vinculada' : 'Sin vincular'}
              </span>
              <span className="flex-1" />
              <button onClick={() => quitar(imp)} className="text-smoke hover:text-red-300" aria-label={`Quitar ${imp.nombre}`} title="Quitar de la lista"><Trash2 size={16} /></button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {puertos.length > 0 && (
                <div className="w-48">
                  <Select value={lista ? imp.puerto : ''} onChange={(e) => e.target.value !== '' && cambiarImp(imp.id, { puerto: Number(e.target.value) })} className="!h-10">
                    {!lista && <option value="">— elegir puerto —</option>}
                    {puertos.map((d, k) => <option key={k} value={k}>{d}{cfg.impresoras.some((o) => o.id !== imp.id && o.puerto === k) ? ' (en uso)' : ''}</option>)}
                  </Select>
                </div>
              )}
              <Boton variante={lista ? 'borde' : 'oro'} onClick={() => vincular(imp)}>{lista ? 'Vincular otro puerto' : '🔌 Vincular'}</Boton>
              {lista && <Boton onClick={() => probar(imp)} cargando={probando === imp.id}>Imprimir prueba</Boton>}
              {lista && <Boton variante="sutil" onClick={() => desvincular(imp)}>Desvincular</Boton>}
            </div>

            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
              <Interruptor activo={imp.estaciones.includes('cocina')} onCambio={(v) => alternarEstacion(imp, 'cocina', v)}
                etiqueta={<span className="inline-flex items-center gap-1"><ChefHat size={14} className="text-gold" /> Comandas de cocina</span>} />
              <Interruptor activo={imp.estaciones.includes('barra')} onCambio={(v) => alternarEstacion(imp, 'barra', v)}
                etiqueta={<span className="inline-flex items-center gap-1"><Martini size={14} className="text-venom" /> Comandas de barra (licores)</span>} />
              <Interruptor activo={imp.tickets} onCambio={() => marcarTickets(imp)}
                etiqueta={<span className="inline-flex items-center gap-1"><Receipt size={14} /> Tickets del cliente y cierres</span>} />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-smoke">
              <span>Papel</span>
              <div className="w-24"><Select value={imp.columnas} onChange={(e) => cambiarImp(imp.id, { columnas: Number(e.target.value) })} className="!h-9"><option value={42}>80 mm</option><option value={32}>58 mm</option></Select></div>
              <span>Velocidad</span>
              <div className="w-28"><Select value={imp.baudios} onChange={(e) => cambiarImp(imp.id, { baudios: Number(e.target.value) })} className="!h-9">{[9600, 19200, 38400, 115200].map((b) => <option key={b} value={b}>{b}</option>)}</Select></div>
              <button onClick={() => { cambiarImp(imp.id, { columnas: 42, baudios: 9600 }); avisos.ok(`${imp.nombre}: JALPOS 80 mm a 9600`); }} className="rounded-full border border-gold/20 px-2.5 py-1 hover:text-ivory">⚙️ JALPOS</button>
            </div>
          </div>
        );
      })}

      <Boton variante={cfg.impresoras.length ? 'borde' : 'oro'} onClick={agregar}>
        <Plus size={16} /> {cfg.impresoras.length ? (cfg.impresoras.length === 1 ? 'Agregar 2.ª impresora (cocina)' : 'Agregar otra impresora') : 'Agregar impresora'}
      </Boton>

      {(sinCocina || sinBarra) && (
        <p className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-100">
          Las comandas de {sinCocina && sinBarra ? 'cocina y barra' : sinCocina ? 'cocina' : 'barra'} no salen por ninguna impresora de este computador
          {sinCocina ? ' (puede que la cocina tenga su propio computador con impresora).' : '.'}
        </p>
      )}

      {cfg.impresoras.length > 0 && (
        <div className="space-y-3 rounded-2xl border border-gold/15 p-4">
          <Interruptor activo={cfg.auto} onCambio={(v) => guardar({ auto: v })} etiqueta={<b>Imprimir solas las comandas nuevas en este computador</b>} />
          <p className="pl-11 text-xs text-smoke">Cada pedido sale una sola vez y por la impresora de su estación, aunque haya otro computador con impresora. Si una falla, se reintenta sola.</p>
          <Interruptor activo={cfg.ticketAlCobrar} onCambio={(v) => guardar({ ticketAlCobrar: v })} etiqueta={<b>Imprimir el ticket del cliente al cobrar</b>} />
          <p className="pl-11 text-xs text-smoke">Sale por la impresora marcada con «Tickets». Si está apagado, se imprime con el botón «Ticket» después de cobrar.</p>
        </div>
      )}
      <p className="text-[11px] text-smoke">Esto se guarda en este computador: cada computador con impresoras se configura una sola vez.</p>
    </div>
  );
}

/** Botón 🖨️ que abre la configuración de las impresoras */
export function BotonImpresora() {
  const cfg = useConfigImpresora();
  const [abierto, setAbierto] = useState(false);
  const { puertos } = usePuertos(abierto);

  if (!cfg) return null;
  const listas = cfg.impresoras.filter((i) => i.puerto < puertos.length);
  const activa = cfg.auto && listas.some((i) => i.estaciones.length);

  return (
    <>
      <Boton onClick={() => setAbierto(true)} title={activa ? `Imprimiendo: ${listas.map((i) => `${i.nombre} (${i.estaciones.join(' y ') || 'tickets'})`).join(' · ')}` : 'Impresoras'} aria-label="Impresoras">
        <Printer size={16} className={activa ? 'text-venom' : ''} />
        {activa && <span className="text-xs text-venom">{listas.length}</span>}
        {activa && <span className="h-2 w-2 animate-pulse rounded-full bg-venom" />}
      </Boton>
      {abierto && (
        <Modal titulo="Impresoras térmicas" subtitulo="JALPOS / JAL-880L u otras ESC/POS, por Bluetooth o USB, en este computador" onCerrar={() => setAbierto(false)} ancho="max-w-2xl"
          pie={<Boton variante="oro" onClick={() => setAbierto(false)}>Listo</Boton>}>
          <PanelImpresora />
        </Modal>
      )}
    </>
  );
}
