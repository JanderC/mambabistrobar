'use client';

import { textoMod } from '@/lib/admin/modificadores';
import { BellRing, Check, Footprints, Hand, ChefHat, ChevronRight, Clock, Flame, Martini, Printer, QrCode, Send, UserRound, Wallet, X, Zap } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useSesion } from '@/components/admin/Sesion';
import type { PedidoQR } from '@/components/admin/pos/BandejaQR';
import type { EnCola } from '@/components/admin/pos/ColaCobro';
import { Cobro } from '@/components/admin/pos/Cobro';
import type { Cuenta } from '@/components/admin/pos/tipos';
import { Boton, Interruptor, Modal, useAvisos, useDatos } from '@/components/admin/ui';
import { adm } from '@/lib/admin/api';
import { type Tasa, dinero, hace } from '@/lib/admin/moneda';
import { useVivo } from '@/lib/admin/vivo';

/** Un producto tal como lo ve la pantalla de comandas */
type Item = {
  id: number; cuenta_id: number; nombre: string; presentacion: string | null; cantidad: number; notas: string | null; estado: 'pendiente' | 'preparando' | 'listo';
  estacion: string; ronda: number; creado_en: string; cuenta: string; tipo: string; nombre_cliente: string | null; mesa_numero: number | null; mesa_nombre: string | null;
  mesa_tipo: string | null; mesonero: string | null; mesonero_id: number | null; asignado: string | null; modificadores: { tipo: string; nombre: string; cantidad: number }[];
};
/** Lo que se mandó junto: una ronda de una cuenta */
type Pedido = { clave: string; estacion: string; cuenta_id: number; lugar: string; cliente: string | null; mesonero: string | null; mesonero_id: number | null; asignado: string | null; desde: string; items: Item[] };
type Miembro = { id: number; nombre: string; rol: string };

const lugarDe = (i: { tipo: string; mesa_numero: number | null; mesa_nombre: string | null; mesa_tipo: string | null }) =>
  i.tipo === 'llevar' ? 'Para llevar' : i.mesa_tipo === 'barra' || !i.mesa_numero ? 'Barra' : (i.mesa_nombre ?? `Mesa ${i.mesa_numero}`);

function agrupar(items: Item[]): Pedido[] {
  const m = new Map<string, Pedido>();
  for (const i of items) {
    // Cocina y barra van por separado: cada una prepara, marca listo y entrega lo suyo
    const clave = `${i.cuenta_id}-${i.ronda}-${i.estacion}`;
    if (!m.has(clave)) m.set(clave, { clave, estacion: i.estacion, cuenta_id: i.cuenta_id, lugar: lugarDe(i), cliente: i.nombre_cliente, mesonero: i.mesonero, mesonero_id: i.mesonero_id ?? null, asignado: i.asignado ?? null, desde: i.creado_en, items: [] });
    m.get(clave)!.items.push(i);
  }
  return [...m.values()].sort((a, b) => a.desde.localeCompare(b.desde));
}

/** Una mesa llamó al mesonero (tablet o QR) */
type Llamada = { id: number; mesa_numero: number; mesa_tipo: string; motivo: string; estado: 'pendiente' | 'en_camino'; escalada: boolean; veces: number; mesonero: string | null; por: string | null; creada_en: string };

const minutos = (iso: string) => (Date.now() - new Date(iso).getTime()) / 60_000;
/** «cocina», «barra» o «cocina y barra» según lo que lleva el pedido */
const destinoTexto = (est: string[]) => (est.includes('cocina') && est.includes('barra') ? 'cocina y barra' : est.includes('cocina') ? 'cocina' : 'barra');
const MOTIVOS = ['Se agotó, ¿quieres otra cosa?', 'Ya te lo tomó tu mesero', 'Pedido repetido', 'La cocina ya cerró'];

/**
 * La pantalla principal de quien atiende: el camino de cada pedido en 4 pasos, con un solo botón grande en cada tarjeta.
 *   1. Recibir: lo que llega (QR y lo de cocina de los mesoneros) → «Mandar» y sale la comanda a cocina / barra.
 *   2. Preparando: lo que está en cocina y barra → «¡Listo!».
 *   3. Llevar a la mesa → «Entregado».
 *   4. Cobrar: las mesas que pidieron la cuenta → «Cobrar».
 */
export function TableroPedidos() {
  const router = useRouter();
  const avisos = useAvisos();
  const { es } = useSesion();
  const qr = useDatos<PedidoQR[]>('/pedidos-qr', 20_000);
  const porEnviar = useDatos<Item[]>('/comandas/por-enviar', 20_000);
  const comandas = useDatos<Item[]>('/comandas', 20_000);
  const cola = useDatos<EnCola[]>('/cuentas/cola-cobro', 20_000);
  const ajustes = useDatos<{ qr_auto_aceptar: boolean; cocina_pasa_por_barra: boolean }>('/config/ajustes');
  const tasa = useDatos<Tasa>('/tasas/actual');
  // Quién puede llevar pedidos a las mesas
  const equipo = useDatos<Miembro[]>('/usuarios/equipo');
  const llevan = (equipo.datos ?? []).filter((m) => ['mesonero', 'cajero', 'barra', 'gerente'].includes(m.rol));
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [rechazar, setRechazar] = useState<PedidoQR | null>(null);
  const [motivo, setMotivo] = useState('');
  const [elegirCuenta, setElegirCuenta] = useState<PedidoQR | null>(null);
  const [cobrar, setCobrar] = useState<Cuenta | null>(null);
  const [, tic] = useState(0);

  const llamadas = useDatos<Llamada[]>('/llamadas', 30_000);
  const recargarTodo = () => { qr.recargar(); porEnviar.recargar(); comandas.recargar(); cola.recargar(); llamadas.recargar(); };
  useVivo((e) => {
    if (['pedido', 'comanda', 'pedido_qr', 'cuenta', 'cobro', 'reconectado'].includes(e.tipo)) recargarTodo();
    if (e.tipo === 'llamada') llamadas.recargar();
  });
  useEffect(() => {
    const id = setInterval(() => tic((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const [estacion, setEstacion] = useState<'todo' | 'cocina' | 'barra'>('todo');
  const [orden, setOrden] = useState<'tiempo' | 'mesa'>('tiempo');
  const [buscar, setBuscar] = useState('');
  const diario = useDatos<{ totales: { cobrado: number; por_cobrar: number; cuentas_abiertas: number; cuentas_cobradas: number }; moneda: 'COP' | 'USD' | 'VES' }>('/caja/diario', 60_000);

  const qrPendientes = (qr.datos ?? []).filter((p) => p.estado === 'pendiente');
  const enBarra = useMemo(() => agrupar(porEnviar.datos ?? []), [porEnviar.datos]);

  // Fila por aceptar: todo lo que llegó y espera a alguien, en orden de llegada
  type EnFila = { tipo: 'qr'; desde: string; p: PedidoQR } | { tipo: 'barra'; desde: string; g: Pedido };
  const fila: EnFila[] = [
    ...qrPendientes.map((p) => ({ tipo: 'qr' as const, desde: p.creado_en, p })),
    ...enBarra.map((g) => ({ tipo: 'barra' as const, desde: g.desde, g })),
  ].sort((a, b) => a.desde.localeCompare(b.desde));

  // Zona de comandas: todo lo aceptado, filtrado por estación / búsqueda y ordenado como se prefiera
  const sinTildes = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const grupos = useMemo(() => {
    const n = sinTildes(buscar.trim());
    const items = (comandas.datos ?? []).filter((i) => estacion === 'todo' || i.estacion === estacion);
    const g = agrupar(items).filter((x) => !n || sinTildes(`${x.lugar} ${x.cliente ?? ''} ${x.mesonero ?? ''}`).includes(n));
    return orden === 'mesa' ? g.sort((a, b) => a.lugar.localeCompare(b.lugar, 'es', { numeric: true }) || a.desde.localeCompare(b.desde)) : g;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comandas.datos, estacion, buscar, orden]);
  const enCola = grupos.filter((g) => g.items.every((i) => i.estado === 'pendiente'));
  const preparando = grupos.filter((g) => !g.items.every((i) => i.estado === 'pendiente') && !g.items.every((i) => i.estado === 'listo'));
  const listos = grupos.filter((g) => g.items.every((i) => i.estado === 'listo'));
  const pidieron = (cola.datos ?? []).filter((c) => !buscar.trim() || sinTildes(`mesa ${c.mesa_numero ?? 'barra'} ${c.nombre_cliente ?? ''}`).includes(sinTildes(buscar.trim())));

  // Estado general
  const todasComandas = comandas.datos ?? [];
  const todosGrupos = agrupar(todasComandas);
  const enCurso = todosGrupos.filter((g) => g.items.some((i) => i.estado !== 'listo'));
  const esperaProm = enCurso.length ? Math.round(enCurso.reduce((t, g) => t + minutos(g.desde), 0) / enCurso.length) : 0;
  const masViejo = enCurso.length ? Math.round(Math.max(...enCurso.map((g) => minutos(g.desde)))) : 0;
  const unidades = (est: string) => todasComandas.filter((i) => i.estacion === est && i.estado !== 'listo').reduce((t, i) => t + Number(i.cantidad), 0);
  const listosTotal = todosGrupos.filter((g) => g.items.every((i) => i.estado === 'listo')).length;

  /** Corre una acción, marca el botón ocupado y recarga */
  const hacer = async (clave: string, fn: () => Promise<unknown>, ok?: string) => {
    setOcupado(clave);
    try {
      await fn();
      if (ok) avisos.ok(ok);
      recargarTodo();
    } catch (e) {
      avisos.error(e);
    } finally {
      setOcupado(null);
    }
  };

  const aceptar = (p: PedidoQR, cuentaId: number | null = null) => {
    if (cuentaId == null && p.cuentas_abiertas.length > 1 && !p.cuenta_nueva && !p.cuenta_destino) return setElegirCuenta(p);
    setElegirCuenta(null);
    return hacer(`qr-${p.id}`, () => adm(`/pedidos-qr/${p.id}/aceptar`, { method: 'POST', body: { cuenta_id: cuentaId } }), `${p.mesa_tipo === 'barra' ? 'Barra' : `Mesa ${p.mesa_numero}`}: enviado a ${destinoTexto([...new Set(p.resumen.map((l) => l.estacion))])}`);
  };
  const estado = (g: Pedido, ids: number[], nuevo: 'preparando' | 'listo' | 'entregado', ok?: string) =>
    hacer(`${g.clave}-${nuevo}`, () => adm('/comandas/lote', { method: 'POST', body: { ids, estado: nuevo } }), ok);
  const asignar = (g: Pedido, mesoneroId: number | null) =>
    hacer(`asig-${g.clave}`, () => adm(`/cuentas/${g.cuenta_id}`, { method: 'PATCH', body: { mesonero_id: mesoneroId } }),
      mesoneroId ? `${g.lugar}: lo lleva ${llevan.find((m) => m.id === mesoneroId)?.nombre ?? 'el mesonero'}` : `${g.lugar}: sin mesonero`);
  const abrirCobro = (id: number) => hacer(`cobro-${id}`, async () => setCobrar(await adm<Cuenta>(`/cuentas/${id}`)));
  const cambiarAjuste = (clave: 'qr_auto_aceptar' | 'cocina_pasa_por_barra', valor: boolean) =>
    hacer(`aj-${clave}`, async () => ajustes.setDatos(await adm('/config/operacion', { method: 'PUT', body: { [clave]: valor } })));

  // El camino de cada pedido, en 4 pasos: recibir → preparar → llevar → cobrar
  const enPreparacion = [...enCola, ...preparando].sort((a, b) => (orden === 'mesa' ? a.lugar.localeCompare(b.lugar, 'es', { numeric: true }) : 0) || a.desde.localeCompare(b.desde));
  const PASOS = [
    { id: 'recibir', n: fila.length, titulo: 'Recibir', sub: fila.length ? 'pedidos nuevos' : 'nada nuevo', icono: <BellRing size={20} />, color: 'sky' as Color },
    { id: 'preparar', n: enCurso.length, titulo: 'Preparando', sub: `cocina ${unidades('cocina')} · barra ${unidades('barra')}`, icono: <Flame size={20} />, color: (masViejo > 20 ? 'red' : 'gold') as Color },
    { id: 'llevar', n: listosTotal, titulo: 'Llevar', sub: 'listos para la mesa', icono: <Send size={20} />, color: 'venom' as Color },
    { id: 'cobrar', n: cola.datos?.length ?? 0, titulo: 'Cobrar', sub: 'pidieron la cuenta', icono: <Wallet size={20} />, color: 'violet' as Color },
  ];
  const ir = (id: string) => document.getElementById(`paso-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const recibirTodo = () => hacer('todo', async () => {
    for (const f of fila) {
      if (f.tipo === 'qr') await adm(`/pedidos-qr/${f.p.id}/aceptar`, { method: 'POST', body: { cuenta_id: null } });
      else await adm('/comandas/enviar-cocina', { method: 'POST', body: { ids: f.g.items.map((i) => i.id) } });
    }
  }, `${fila.length} pedidos enviados a cocina y barra`);
  const puedeTodo = fila.length > 1 && fila.every((f) => f.tipo === 'barra' || f.p.cuentas_abiertas.length <= 1 || f.p.cuenta_nueva || f.p.cuenta_destino);

  return (
    <div>
      {/* ============================================================ Mesas que llaman al mesonero */}
      {!!llamadas.datos?.length && (
        <div className="mb-3 flex flex-wrap gap-2">
          {llamadas.datos.map((l) => (
            <div key={l.id} className={`flex min-w-64 flex-1 items-center gap-3 rounded-2xl border-2 px-3 py-2 ${l.estado === 'en_camino' ? 'border-venom/40 bg-venom/5' : 'animate-pulse border-red-400/70 bg-red-500/10'}`}>
              <Hand size={22} className={l.estado === 'en_camino' ? 'text-venom' : 'text-red-300'} />
              <div className="min-w-0 flex-1">
                <p className="font-display text-lg leading-tight">{l.mesa_tipo === 'barra' ? 'Barra' : `Mesa ${l.mesa_numero}`} llama{l.veces > 1 ? ` (×${l.veces})` : ''}</p>
                <p className="truncate text-xs text-smoke">
                  {l.motivo} · {hace(l.creada_en)}
                  {l.estado === 'en_camino' ? ` · va ${l.por}` : l.escalada ? ' · a todos' : l.mesonero ? ` · avisado ${l.mesonero}` : ''}
                </p>
              </div>
              {l.estado === 'pendiente' ? (
                <Boton variante="oro" cargando={ocupado === `ll-${l.id}`} onClick={() => hacer(`ll-${l.id}`, () => adm(`/llamadas/${l.id}/voy`, { method: 'POST' }), 'La mesa ve que vas en camino')}><Footprints size={16} /> Voy</Boton>
              ) : (
                <Boton cargando={ocupado === `ll-${l.id}`} onClick={() => hacer(`ll-${l.id}`, () => adm(`/llamadas/${l.id}/atendida`, { method: 'POST' }))}><Check size={16} /> Atendida</Boton>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ============================================================ El camino: 4 pasos con su cantidad */}
      <div className="mb-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
        {PASOS.map((p, k) => (
          <button key={p.id} onClick={() => ir(p.id)}
            className={`relative flex items-center gap-3 rounded-2xl border-2 px-3 py-2.5 text-left transition hover:brightness-110 ${p.n ? `${COLORES[p.color].borde} bg-white/[.04]` : 'border-white/5 bg-[#03100b]'}`}>
            <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${p.n ? `${COLORES[p.color].burbuja} text-void` : 'bg-white/5 text-smoke'} ${p.n && k === 0 ? 'animate-pulse' : ''}`}>{p.icono}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] tracking-wider text-smoke uppercase">{k + 1}. {p.titulo}</span>
              <span className="block truncate text-xs text-smoke">{p.sub}</span>
            </span>
            <span className={`font-display text-4xl leading-none tabular-nums ${p.n ? COLORES[p.color].titulo : 'text-smoke/50'}`}>{p.n}</span>
            {k < 3 && <ChevronRight size={18} className="absolute top-1/2 -right-3.5 z-10 hidden -translate-y-1/2 text-gold/40 lg:block" />}
          </button>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs text-smoke">
        <span className={masViejo > 20 ? 'font-semibold text-red-300' : ''}><Clock size={12} className="mr-1 inline" />Espera {esperaProm} min{masViejo ? ` · el más viejo ${masViejo} min` : ''}</span>
        {diario.datos && <span>{diario.datos.totales.cuentas_abiertas} cuentas abiertas · {dinero(diario.datos.totales.por_cobrar, diario.datos.moneda)} por cobrar</span>}
        {diario.datos && <button onClick={() => router.push('/admin/caja')} className="text-venom hover:underline">Cobrado hoy {dinero(diario.datos.totales.cobrado, diario.datos.moneda)} →</button>}
        {/* Automatización: lo que el sistema hace solo */}
        {es('gerente') && ajustes.datos && (
          <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="flex items-center gap-1 text-gold-light"><Zap size={13} /> Automático:</span>
            <Interruptor activo={ajustes.datos.qr_auto_aceptar} onCambio={(v) => cambiarAjuste('qr_auto_aceptar', v)} etiqueta={<span className="text-xs">Recibir solos los del QR</span>} />
            <Interruptor activo={!ajustes.datos.cocina_pasa_por_barra} onCambio={(v) => cambiarAjuste('cocina_pasa_por_barra', !v)} etiqueta={<span className="text-xs">Mesoneros mandan directo a cocina</span>} />
          </span>
        )}
      </div>

      {/* ============================================================ 1. Recibir */}
      <section id="paso-recibir" className={`mb-4 scroll-mt-20 rounded-3xl border-2 p-3 ${fila.length ? 'border-sky-400/60 bg-sky-400/5' : 'border-white/5 bg-[#03100b]'}`}>
        <div className="flex flex-wrap items-center gap-2 px-1">
          <h2 className="flex items-center gap-2 font-display text-xl text-sky-200">
            <BellRing size={19} className={fila.length ? 'animate-bounce' : ''} /> 1. Recibir pedidos
          </h2>
          <span className="text-xs text-smoke">{fila.length ? 'Revisa y toca «Mandar»: sale la comanda a cocina y barra' : 'Nada nuevo. Lo del QR y lo de los mesoneros llega aquí con sonido.'}</span>
          {puedeTodo && (
            <Boton variante="oro" tam="lg" className="ml-auto" cargando={ocupado === 'todo'} onClick={recibirTodo}>
              <Send size={17} /> Mandar los {fila.length}
            </Boton>
          )}
        </div>
        {fila.length > 0 && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {fila.map((f, k) => {
              if (f.tipo === 'qr') {
                const est = [...new Set(f.p.resumen.map((l) => l.estacion))];
                return (
                  <Tarjeta key={`qr-${f.p.id}`} color="sky" numero={k + 1} lugar={f.p.mesa_tipo === 'barra' ? 'Barra' : `Mesa ${f.p.mesa_numero}`} cliente={f.p.nombre_cliente}
                    etiqueta={<><QrCode size={12} /> Pidió el cliente {f.p.desde_tablet ? 'en la tablet' : 'por QR'} · {dinero(f.p.total, f.p.moneda)}</>} desde={f.p.creado_en}>
                    {f.p.con_licor && <p className="mb-1.5 rounded-lg bg-gold/15 px-2 py-1 text-xs font-semibold text-gold-light">🍾 Licor: confírmalo con la mesa (lo aprueba el mesonero)</p>}
                    {f.p.cuenta_nueva ? <p className="mb-1.5 rounded-lg bg-orange-500/15 px-2 py-1 text-xs font-semibold text-orange-200">Clientes nuevos · cuenta aparte</p>
                      : f.p.destino_numero ? <p className="mb-1.5 rounded-lg bg-venom/15 px-2 py-1 text-xs text-venom">Se suma a {f.p.destino_numero}</p>
                      : f.p.cuentas_abiertas.length === 1 ? <p className="mb-1.5 rounded-lg bg-white/5 px-2 py-1 text-xs text-smoke">Va a {f.p.cuentas_abiertas[0].numero}{f.p.cuentas_abiertas[0].nombre_cliente ? ` · ${f.p.cuentas_abiertas[0].nombre_cliente}` : ''}</p> : null}
                    <ul className="space-y-1.5">
                      {f.p.resumen.map((l, x) => (
                        <li key={x}><Linea grande cantidad={l.cantidad} nombre={l.nombre} presentacion={l.presentacion} estacion={l.estacion} extra={[...l.detalle, ...(l.notas ? [`“${l.notas}”`] : [])]} /></li>
                      ))}
                      {f.p.nota && <li className="text-sm text-sky-200">“{f.p.nota}”</li>}
                    </ul>
                    <div className="mt-3 grid grid-cols-[auto_1fr] gap-2">
                      <Boton tam="lg" onClick={() => { setRechazar(f.p); setMotivo(''); }} aria-label="Rechazar" title="Rechazar"><X size={18} /></Boton>
                      <Boton variante="oro" tam="lg" cargando={ocupado === `qr-${f.p.id}`} onClick={() => aceptar(f.p)}>
                        <Send size={17} /> Mandar a {destinoTexto(est)}
                      </Boton>
                    </div>
                  </Tarjeta>
                );
              }
              return (
                <Tarjeta key={`b-${f.g.clave}`} color="orange" numero={k + 1} lugar={f.g.lugar} cliente={f.g.cliente} desde={f.g.desde}
                  etiqueta={<><UserRound size={12} /> Lo tomó {f.g.mesonero ?? 'el mesonero'} · toca para ver la cuenta</>} onAbrir={() => router.push(`/admin/cuenta/${f.g.cuenta_id}`)}>
                  <ul className="space-y-1.5">{f.g.items.map((i) => <li key={i.id}><LineaItem grande i={i} /></li>)}</ul>
                  <Boton variante="oro" tam="lg" className="mt-3 w-full" cargando={ocupado === `env-${f.g.clave}`}
                    onClick={() => hacer(`env-${f.g.clave}`, () => adm('/comandas/enviar-cocina', { method: 'POST', body: { ids: f.g.items.map((i) => i.id) } }), `${f.g.lugar}: enviado a cocina`)}>
                    <Printer size={17} /> Mandar a cocina
                  </Boton>
                </Tarjeta>
              );
            })}
          </div>
        )}
      </section>

      {/* ============================================================ 2–4. Preparando → Llevar → Cobrar */}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl border border-gold/20 p-0.5">
          {([['todo', 'Todo'], ['cocina', 'Cocina'], ['barra', 'Barra']] as const).map(([v, t]) => (
            <button key={v} onClick={() => setEstacion(v)} className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm ${estacion === v ? 'bg-gold font-semibold text-void' : 'text-smoke hover:text-ivory'}`}>
              {v === 'cocina' && <ChefHat size={13} />}{v === 'barra' && <Martini size={13} />}{t}
            </button>
          ))}
        </div>
        <div className="flex rounded-xl border border-gold/20 p-0.5">
          {([['tiempo', 'Más antiguo primero'], ['mesa', 'Por mesa']] as const).map(([v, t]) => (
            <button key={v} onClick={() => setOrden(v)} className={`rounded-lg px-3 py-1.5 text-sm ${orden === v ? 'bg-gold/20 text-gold-light' : 'text-smoke hover:text-ivory'}`}>{t}</button>
          ))}
        </div>
        <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar mesa o cliente…"
          className="h-9 min-w-40 flex-1 rounded-xl border border-gold/20 bg-void/60 px-3 text-sm text-ivory outline-none placeholder:text-smoke/60 sm:max-w-60" />
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <Columna id="paso-preparar" titulo="2. Preparando" icono={<Flame size={17} />} n={enPreparacion.length} color="gold" vacio="Lo que mandes a cocina y barra aparece aquí hasta que esté listo.">
          {enPreparacion.map((g) => {
            const sinEmpezar = g.items.every((i) => i.estado === 'pendiente');
            return (
              <Comanda key={g.clave} g={g} equipo={llevan} onAsignar={(id) => asignar(g, id)} onAbrir={() => router.push(`/admin/cuenta/${g.cuenta_id}`)}
                onItem={(i) => estado(g, [i.id], 'listo')}
                acciones={<div className="flex gap-2">
                  {sinEmpezar && <Boton title="Marcar que ya lo están preparando (el cliente lo ve)" cargando={ocupado === `${g.clave}-preparando`} onClick={() => estado(g, g.items.map((i) => i.id), 'preparando')}><Flame size={15} /> Empezar</Boton>}
                  <Boton variante="verde" tam="lg" className="flex-1" cargando={ocupado === `${g.clave}-listo`}
                    onClick={() => estado(g, g.items.filter((i) => i.estado !== 'listo').map((i) => i.id), 'listo', `${g.lugar}: listo para llevar`)}><Check size={18} /> ¡Listo!</Boton>
                </div>} />
            );
          })}
        </Columna>

        <Columna id="paso-llevar" titulo="3. Llevar a la mesa" icono={<Send size={17} />} n={listos.length} color="venom" vacio="Cuando algo esté listo aparece aquí para llevarlo.">
          {listos.map((g) => (
            <Comanda key={g.clave} g={g} equipo={llevan} onAsignar={(id) => asignar(g, id)} onAbrir={() => router.push(`/admin/cuenta/${g.cuenta_id}`)}
              acciones={<Boton variante="oro" tam="lg" className="w-full" cargando={ocupado === `${g.clave}-entregado`}
                onClick={() => estado(g, g.items.map((i) => i.id), 'entregado', `${g.lugar}: entregado`)}><Check size={17} /> Entregado</Boton>} />
          ))}
        </Columna>

        <Columna id="paso-cobrar" titulo="4. Cobrar" icono={<Wallet size={17} />} n={pidieron.length} color="violet" vacio="Cuando una mesa pida la cuenta aparece aquí.">
          {pidieron.map((c) => (
            <Tarjeta key={c.id} color="violet" lugar={lugarDe({ tipo: c.tipo, mesa_numero: c.mesa_numero, mesa_nombre: null, mesa_tipo: c.mesa_tipo })} cliente={c.nombre_cliente}
              etiqueta={c.cobro_nota ?? c.mesonero ?? undefined} desde={c.cobro_solicitado_en} onAbrir={() => router.push(`/admin/cuenta/${c.id}`)}>
              <p className="font-display text-3xl font-light text-gold-light">{dinero(c.total - c.pagado, c.moneda)}</p>
              <p className="text-xs text-smoke">{c.items} {Number(c.items) === 1 ? 'producto' : 'productos'} · {c.personas} {c.personas === 1 ? 'persona' : 'personas'}</p>
              <Boton variante="oro" tam="lg" className="mt-2 w-full" cargando={ocupado === `cobro-${c.id}`} onClick={() => abrirCobro(c.id)}><Wallet size={16} /> Cobrar</Boton>
            </Tarjeta>
          ))}
        </Columna>
      </div>

      {/* La mesa tiene varias cuentas: a cuál va el pedido del QR */}
      {elegirCuenta && (
        <Modal titulo={`Mesa ${elegirCuenta.mesa_numero}: ¿a qué cuenta va?`} onCerrar={() => setElegirCuenta(null)} ancho="max-w-md">
          <div className="grid gap-2">
            {elegirCuenta.cuentas_abiertas.map((c) => (
              <Boton key={c.id} tam="lg" onClick={() => aceptar(elegirCuenta, c.id)}>{c.numero}{c.nombre_cliente ? ` · ${c.nombre_cliente}` : ''}{c.mesonero ? ` · ${c.mesonero}` : ''}</Boton>
            ))}
          </div>
        </Modal>
      )}

      {rechazar && (
        <Modal titulo={`Rechazar el pedido de ${rechazar.mesa_tipo === 'barra' ? 'la barra' : `la mesa ${rechazar.mesa_numero}`}`} subtitulo="El cliente lo ve en su celular con el motivo." onCerrar={() => setRechazar(null)} ancho="max-w-md"
          pie={<><Boton variante="sutil" onClick={() => setRechazar(null)}>Volver</Boton>
            <Boton variante="peligro" disabled={motivo.trim().length < 3} cargando={ocupado === `rech-${rechazar.id}`}
              onClick={() => hacer(`rech-${rechazar.id}`, async () => { await adm(`/pedidos-qr/${rechazar.id}/rechazar`, { method: 'POST', body: { motivo } }); setRechazar(null); }, 'Pedido rechazado')}>Rechazar</Boton></>}>
          <div className="flex flex-wrap gap-1.5">
            {MOTIVOS.map((m) => <button key={m} onClick={() => setMotivo(m)} className={`rounded-full border px-3 py-1.5 text-sm ${motivo === m ? 'border-gold bg-gold/15' : 'border-gold/20 text-smoke'}`}>{m}</button>)}
          </div>
          <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="U otro motivo…" className="mt-3 h-11 w-full rounded-xl border border-gold/20 bg-void/60 px-3 text-ivory outline-none" />
        </Modal>
      )}

      {cobrar && tasa.datos && <Cobro cuenta={cobrar} tasa={tasa.datos} onCerrar={() => { setCobrar(null); recargarTodo(); }} onPagado={() => recargarTodo()} />}
    </div>
  );
}

// ====================================================================== Piezas
const COLORES = {
  sky: { borde: 'border-sky-400/60', titulo: 'text-sky-200', burbuja: 'bg-sky-400' },
  orange: { borde: 'border-orange-400/60', titulo: 'text-orange-200', burbuja: 'bg-orange-400' },
  gold: { borde: 'border-gold/50', titulo: 'text-gold-light', burbuja: 'bg-gold' },
  red: { borde: 'border-red-400/70', titulo: 'text-red-200', burbuja: 'bg-red-400' },
  venom: { borde: 'border-venom/60', titulo: 'text-venom', burbuja: 'bg-venom' },
  violet: { borde: 'border-violet-400/60', titulo: 'text-violet-200', burbuja: 'bg-violet-400' },
};
type Color = keyof typeof COLORES;

function Columna({ id, titulo, icono, n, color, vacio, children }: { id?: string; titulo: string; icono: ReactNode; n: number; color: Color; vacio: string; children: ReactNode }) {
  return (
    <section id={id} className="flex min-h-40 scroll-mt-20 flex-col rounded-3xl border border-white/5 bg-[#03100b] p-2.5">
      <h2 className={`mb-2 flex items-center gap-2 px-1.5 pt-1 font-display text-base ${COLORES[color].titulo}`}>
        {icono} {titulo}
        <span className={`ml-auto grid h-7 min-w-7 place-items-center rounded-full px-2 text-sm font-bold text-void ${n ? COLORES[color].burbuja : 'bg-white/10 text-smoke'}`}>{n}</span>
      </h2>
      <div className="flex flex-1 flex-col gap-2.5">
        {n === 0 ? <p className="grid flex-1 place-items-center rounded-2xl border-2 border-dashed border-white/5 px-4 py-8 text-center text-sm text-smoke">{vacio}</p> : children}
      </div>
    </section>
  );
}

function Tarjeta({ color, lugar, cliente, etiqueta, desde, onAbrir, numero, children }: {
  color: Color; lugar: string; cliente: string | null; etiqueta?: ReactNode; desde: string; onAbrir?: () => void; numero?: number; children: ReactNode;
}) {
  const tarde = minutos(desde) > 15;
  return (
    <article className={`rounded-2xl border-2 bg-[#06140f] p-3 ${COLORES[color].borde}`}>
      <button className="block w-full text-left" onClick={onAbrir} disabled={!onAbrir}>
        <div className="flex items-start gap-2">
          {numero != null && <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-bold text-void ${COLORES[color].burbuja}`}>{numero}</span>}
          <p className="min-w-0 flex-1 truncate font-display text-xl leading-tight">{lugar}{cliente && <span className="text-base text-smoke"> · {cliente}</span>}</p>
          <span className={`flex shrink-0 items-center gap-1 text-xs ${tarde ? 'font-semibold text-red-300' : 'text-smoke'}`}><Clock size={11} /> {hace(desde)}</span>
        </div>
        {etiqueta && <p className="mt-0.5 flex items-center gap-1 text-[11px] text-smoke">{etiqueta}</p>}
      </button>
      <div className="mt-2">{children}</div>
    </article>
  );
}

function Linea({ cantidad, nombre, presentacion, estacion, extra = [], chip, grande = false }: { cantidad: number; nombre: string; presentacion: string | null; estacion: string; extra?: string[]; chip?: ReactNode; grande?: boolean }) {
  return (
    <div className={`flex items-start gap-1.5 ${grande ? 'text-base' : 'text-sm'}`}>
      <b className="text-gold-light tabular-nums">{Number(cantidad)}×</b>
      {estacion === 'cocina' ? <ChefHat size={13} className="mt-0.5 shrink-0 text-gold" /> : <Martini size={13} className="mt-0.5 shrink-0 text-venom" />}
      <span className="min-w-0 flex-1 leading-tight">
        {nombre}{presentacion && !/^(unidad|botella|porci[oó]n|única)$/i.test(presentacion) && <span className="text-smoke"> · {presentacion}</span>}
        {extra.map((x) => <span key={x} className={`block ${grande ? 'text-sm' : 'text-xs'} ${x.startsWith('SIN') ? 'font-semibold text-red-300' : x.startsWith('↕') ? 'font-semibold text-sky-200' : x.startsWith('“') ? 'text-sky-200' : 'text-venom'}`}>{x}</span>)}
      </span>
      {chip}
    </div>
  );
}

function LineaItem({ i, conEstado = false, grande = false }: { i: Item; conEstado?: boolean; grande?: boolean }) {
  const extra = [
    ...i.modificadores.map((m) => textoMod(m)),
    ...(i.notas ? [`“${i.notas}”`] : []),
  ];
  const chip = conEstado
    ? i.estado === 'listo' ? <span className="shrink-0 rounded-full bg-venom/25 px-2 text-[10px] text-venom">Listo</span>
      : i.estado === 'preparando' ? <span className="shrink-0 rounded-full bg-gold/20 px-2 text-[10px] text-gold-light">Preparando</span>
      : <span className="shrink-0 rounded-full bg-white/10 px-2 text-[10px] text-smoke">En cola</span>
    : undefined;
  return <Linea grande={grande} cantidad={i.cantidad} nombre={i.nombre} presentacion={i.presentacion} estacion={i.estacion} extra={extra} chip={chip} />;
}

/** Una cifra del estado general */
function Cifra({ titulo, valor, sub, color, alerta = false, onClick }: { titulo: string; valor: ReactNode; sub?: string; color: Color; alerta?: boolean; onClick?: () => void }) {
  return (
    <button onClick={onClick} disabled={!onClick}
      className={`rounded-2xl border px-3 py-2 text-left transition ${alerta ? `${COLORES[color].borde} bg-white/[.03]` : 'border-white/5 bg-[#03100b]'} ${onClick ? 'hover:border-gold/40' : 'cursor-default'}`}>
      <span className="block text-[10px] tracking-wider text-smoke uppercase">{titulo}</span>
      <span className={`block truncate font-display text-2xl leading-tight ${alerta ? COLORES[color].titulo : 'text-ivory'}`}>{valor}</span>
      {sub && <span className="block truncate text-[11px] text-smoke">{sub}</span>}
    </button>
  );
}

/** Tarjeta de la zona de comandas: el pedido completo; cada producto se toca para marcarlo listo */
function Comanda({ g, equipo, onAsignar, onAbrir, onItem, acciones }: { g: Pedido; equipo: Miembro[]; onAsignar: (id: number | null) => void; onAbrir: () => void; onItem?: (i: Item) => void; acciones: ReactNode }) {
  const enCurso = g.items.some((i) => i.estado !== 'listo');
  return (
    <Tarjeta color={enCurso && minutos(g.desde) > 20 ? 'red' : enCurso ? 'gold' : 'venom'} lugar={g.lugar} cliente={g.cliente} desde={g.desde} onAbrir={onAbrir}>
      <p className={`mb-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${g.estacion === 'cocina' ? 'bg-gold/15 text-gold-light' : 'bg-venom/15 text-venom'}`}>
        {g.estacion === 'cocina' ? <ChefHat size={12} /> : <Martini size={12} />} {g.estacion === 'cocina' ? 'Cocina' : 'Barra'}
      </p>
      {/* Quién lleva este pedido a la mesa: le llega el aviso «listo para llevar» */}
      <label className={`mb-2 flex items-center gap-2 rounded-xl border px-2 py-1 text-xs ${g.mesonero_id ? 'border-venom/30 bg-emerald/20 text-venom' : 'border-orange-400/50 bg-orange-500/10 text-orange-200'}`}>
        <UserRound size={13} className="shrink-0" />
        <span className="shrink-0">{g.mesonero_id ? 'Lleva:' : 'Sin mesonero:'}</span>
        <select value={g.mesonero_id ?? ''} onChange={(e) => onAsignar(e.target.value ? Number(e.target.value) : null)}
          className="min-w-0 flex-1 bg-transparent font-semibold outline-none [&>option]:bg-[#06140f] [&>option]:text-ivory">
          <option value="">— asignar —</option>
          {equipo.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
          {g.mesonero_id && !equipo.some((m) => m.id === g.mesonero_id) && <option value={g.mesonero_id}>{g.asignado ?? 'Asignado'}</option>}
        </select>
      </label>
      <ul className="space-y-1">
        {g.items.map((i) => (
          <li key={i.id}>
            {onItem ? (
              <button className="w-full rounded-lg text-left hover:bg-white/5" disabled={i.estado === 'listo'} onClick={() => onItem(i)} title="Tocar para marcar este producto listo">
                <LineaItem i={i} conEstado />
              </button>
            ) : <LineaItem i={i} />}
          </li>
        ))}
      </ul>
      <div className="mt-2">{acciones}</div>
    </Tarjeta>
  );
}
