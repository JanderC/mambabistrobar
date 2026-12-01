'use client';

import { BellRing, Check, MessageCircle, Receipt, Repeat, Star, ChefHat, Clock, Flame, Loader2, Martini, Minus, Plus, Search, Send, ShoppingBag, Trash2, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Configurador } from '@/components/admin/pos/Configurador';
import { type DatosCuenta, PagarCuentaQR } from '@/components/PagarCuentaQR';
import type { Borrador, CategoriaCat, ProductoCat } from '@/components/admin/pos/tipos';
import { Boton, Input, Modal } from '@/components/admin/ui';
import { API_URL } from '@/lib/api';
import { type Moneda, dinero } from '@/lib/admin/moneda';

type Carta = {
  local: { nombre: string };
  mesa: { numero: number; nombre: string | null; zona: string | null; lugar: string };
  moneda: Moneda;
  pedidos_activos: boolean;
  /** Cuentas abiertas de la mesa (de este u otro grupo): para preguntar «¿estás con ellos?» */
  cuentas_abiertas?: { id: number; nombre: string; personas: number; minutos: number }[];
  categorias: CategoriaCat[];
};
type Linea = { nombre: string; presentacion: string | null; cantidad: number; detalle: string[]; subtotal: number };
type EstadoItem = 'pendiente' | 'preparando' | 'listo' | 'entregado';
type MiPedido = {
  id: number; estado: 'pendiente' | 'aceptado' | 'rechazado'; motivo: string | null; resumen: Linea[]; total: number; moneda: Moneda; creado_en: string;
  /** Bebidas con alcohol: van aparte y las confirma el mesonero */
  con_licor?: boolean;
  /** Ya aceptado: cada producto con su estado en cocina / barra */
  items?: { nombre: string; presentacion: string | null; cantidad: number; estado: EstadoItem; estacion: string }[];
};

/** Etapas que ve el cliente: recibido → confirmado → preparando → ¡listo! → entregado */
const ETAPAS = ['Recibido', 'Confirmado', 'Preparando', '¡Listo!', 'Entregado'] as const;
function etapa(p: MiPedido): number {
  if (p.estado === 'pendiente') return 0;
  const it = p.items ?? [];
  if (!it.length) return 1;
  if (it.every((i) => i.estado === 'entregado')) return 4;
  if (it.every((i) => i.estado === 'listo' || i.estado === 'entregado')) return 3;
  if (it.some((i) => i.estado !== 'pendiente')) return 2;
  return 1;
}
const enCurso = (p: MiPedido) => p.estado === 'pendiente' || (p.estado === 'aceptado' && etapa(p) < 4 && Date.now() - new Date(p.creado_en).getTime() < 4 * 3600_000);
const TEXTO_ITEM: Record<EstadoItem, { texto: string; clase: string }> = {
  pendiente: { texto: 'En cola', clase: 'bg-white/10 text-smoke' },
  preparando: { texto: 'Preparando', clase: 'bg-gold/20 text-gold-light' },
  listo: { texto: '¡Listo!', clase: 'bg-venom/25 text-venom' },
  entregado: { texto: 'Entregado', clase: 'bg-sky-500/20 text-sky-200' },
};

const sinTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const hora = (iso: string) => new Date(iso).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });

async function api<T>(ruta: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/qr/${ruta}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
  } catch {
    throw new Error('Sin conexión. Revisa el internet de tu celular e inténtalo de nuevo.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'Algo salió mal. Inténtalo de nuevo.');
  return data as T;
}

/**
 * Carta del cliente que abre el QR de la mesa. Arma su pedido con las mismas opciones del POS
 * (presentaciones, sin ingredientes, adicionales, surtidos) y lo envía a la barra, que lo confirma.
 */
export function PedirQR({ token }: { token: string }) {
  const [carta, setCarta] = useState<Carta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [catId, setCatId] = useState<number | 'todas'>('todas');
  const [q, setQ] = useState('');
  const [carrito, setCarrito] = useState<Borrador[]>([]);
  const [config, setConfig] = useState<{ producto: ProductoCat; categoria: CategoriaCat } | null>(null);
  const [verCarrito, setVerCarrito] = useState(false);
  const [nombre, setNombre] = useState('');
  const [nota, setNota] = useState('');
  /** WhatsApp para avisarle cómo va su pedido (se recuerda en este teléfono) */
  const [whatsapp, setWhatsapp] = useState('');
  const [avisarWa, setAvisarWa] = useState(true);
  const [enviando, setEnviando] = useState(false);
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const [misPedidos, setMisPedidos] = useState<MiPedido[]>([]);
  const [recienEnviado, setRecienEnviado] = useState<number | null>(null);

  const clave = `mamba_qr_${token}`;
  const leerIds = useCallback((): number[] => {
    try { return JSON.parse(localStorage.getItem(clave) ?? '[]'); } catch { return []; }
  }, [clave]);

  useEffect(() => {
    api<Carta>(token).then(setCarta).catch((e: Error) => setError(e.message));
    try {
      setNombre(localStorage.getItem('mamba_qr_nombre') ?? '');
      setWhatsapp(localStorage.getItem('mamba_qr_whatsapp') ?? '');
    } catch { /* sin almacenamiento */ }
  }, [token]);

  // Estado de lo que este teléfono ya pidió: se consulta seguido mientras haya algo por confirmar
  const refrescarPedidos = useCallback(async () => {
    const ids = leerIds();
    if (!ids.length) return;
    try { setMisPedidos(await api<MiPedido[]>(`${token}/pedidos?ids=${ids.join(',')}`)); } catch { /* reintenta en el próximo ciclo */ }
  }, [token, leerIds]);
  useEffect(() => { refrescarPedidos(); }, [refrescarPedidos]);
  // Mientras haya algo por confirmar o preparándose, se consulta seguido para que el cliente vea cada cambio
  const hayEnCurso = misPedidos.some(enCurso);
  useEffect(() => {
    if (!hayEnCurso) return;
    const t = setInterval(refrescarPedidos, 5000);
    const alVolver = () => document.visibilityState === 'visible' && refrescarPedidos();
    document.addEventListener('visibilitychange', alVolver);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', alVolver); };
  }, [hayEnCurso, refrescarPedidos]);

  const moneda = carta?.moneda ?? 'COP';
  const puedePedir = !!carta?.pedidos_activos;

  const productos = useMemo(() => {
    if (!carta) return [];
    const n = sinTildes(q.trim());
    return carta.categorias
      .filter((c) => n || catId === 'todas' || c.id === catId)
      .map((c) => ({ categoria: c, productos: c.productos.filter((p) => !n || sinTildes(`${p.nombre} ${p.descripcion ?? ''}`).includes(n)) }))
      .filter((g) => g.productos.length);
  }, [carta, catId, q]);

  const esRapido = (p: ProductoCat) => p.variantes.length === 1 && !p.variantes[0].removibles.length && !p.variantes[0].ajustables?.length && !p.variantes[0].seleccion;
  /** Sin nada que elegir en ninguna presentación: se agrega de un toque */
  const simple = (p: ProductoCat, _c: CategoriaCat) => p.variantes.every((v) => !v.removibles.length && !v.ajustables?.length && !v.seleccion);

  // Lo más pedido (últimos 30 días); si aún no hay ventas, los destacados
  const populares = useMemo(() => {
    if (!carta) return [];
    const todos = carta.categorias.flatMap((categoria) => categoria.productos.map((producto) => ({ producto, categoria })));
    const vendidos = todos.filter((x) => (x.producto.vendidos ?? 0) > 0).sort((a, b) => (b.producto.vendidos ?? 0) - (a.producto.vendidos ?? 0));
    return (vendidos.length >= 3 ? vendidos : [...vendidos, ...todos.filter((x) => x.producto.destacado && !vendidos.includes(x))]).slice(0, 10);
  }, [carta]);

  // «✓ Agregado» un momento sobre la barra del pedido
  const [agregado, setAgregado] = useState<string | null>(null);
  useEffect(() => {
    if (!agregado) return;
    const t = setTimeout(() => setAgregado(null), 1400);
    return () => clearTimeout(t);
  }, [agregado]);
  const sumarVariante = (producto: ProductoCat, categoria: CategoriaCat, v: ProductoCat['variantes'][number]) => {
    if (!puedePedir || agotado(producto) || v.disponibles === 0) return;
    if (!simple(producto, categoria)) return setConfig({ producto, categoria });
    setCarrito((b) => {
      const igual = b.find((x) => x.variante.id === v.id && !x.detalle.length && !x.notas);
      if (igual) return b.map((x) => (x === igual ? { ...x, cantidad: x.cantidad + 1 } : x));
      return [...b, { clave: `${v.id}-${Date.now()}`, producto, variante: v, cantidad: 1, asiento: null, notas: '', sin: [], adicionales: [], seleccion: [], unitario: v.precios[moneda], detalle: [] }];
    });
    setAgregado(`${producto.nombre}${producto.variantes.length > 1 ? ` · ${v.presentacion}` : ''}`);
  };
  const agotado = (p: ProductoCat) => !p.disponible || p.variantes.every((v) => v.disponibles === 0);

  const sumar = (producto: ProductoCat, categoria: CategoriaCat) => {
    if (!puedePedir || agotado(producto)) return;
    // Los adicionales (escarchado, michelado…) son opcionales: un toque agrega el producto solo
    if (!esRapido(producto)) return setConfig({ producto, categoria });
    const v = producto.variantes[0];
    setAgregado(producto.nombre);
    setCarrito((b) => {
      const igual = b.find((x) => x.variante.id === v.id && !x.detalle.length && !x.notas);
      if (igual) return b.map((x) => (x === igual ? { ...x, cantidad: x.cantidad + 1 } : x));
      return [...b, { clave: `${v.id}-${Date.now()}`, producto, variante: v, cantidad: 1, asiento: null, notas: '', sin: [], adicionales: [], seleccion: [], unitario: v.precios[moneda], detalle: [] }];
    });
  };
  const cambiar = (clave: string, delta: number) =>
    setCarrito((b) => b.flatMap((x) => (x.clave !== clave ? [x] : x.cantidad + delta <= 0 ? [] : [{ ...x, cantidad: x.cantidad + delta }])));
  const enCarrito = (p: ProductoCat) => carrito.filter((b) => b.producto.id === p.id).reduce((s, b) => s + b.cantidad, 0);

  const unidades = carrito.reduce((s, b) => s + b.cantidad, 0);
  const total = carrito.reduce((s, b) => s + b.unitario * b.cantidad, 0);

  const [confirmar, setConfirmar] = useState(false);
  const [avisoWa, setAvisoWa] = useState<string | null>(null);

  /** «Pedir lo mismo otra vez»: vuelve a poner en el pedido lo de esa ronda (con los precios y opciones de hoy) */
  const repetir = (pedidoId: number) => {
    if (!carta) return;
    let guardadas: { v: number; c: number; n: string; s: number[]; po: { id: number; cantidad: number }[]; a: Borrador['adicionales']; se: Borrador['seleccion']; u: number; d: string[] }[] = [];
    try { guardadas = JSON.parse(localStorage.getItem(`${clave}_rondas`) ?? '{}')[pedidoId] ?? []; } catch { /* nada guardado */ }
    const todas = carta.categorias.flatMap((c) => c.productos.flatMap((producto) => producto.variantes.map((variante) => ({ producto, variante }))));
    const lineas: Borrador[] = [];
    for (const g of guardadas) {
      const x = todas.find((t) => t.variante.id === g.v);
      if (!x || agotado(x.producto) || x.variante.disponibles === 0) continue;
      const simpleLinea = !g.s.length && !g.po.length && !g.a.length && !g.se.length;
      lineas.push({ clave: `${g.v}-${Date.now()}-${lineas.length}`, producto: x.producto, variante: x.variante, cantidad: g.c, asiento: null, notas: g.n ?? '',
        sin: g.s, porciones: g.po, adicionales: g.a, seleccion: g.se, unitario: simpleLinea ? x.variante.precios[moneda] : g.u, detalle: g.d });
    }
    if (!lineas.length) return setAgregado('Esos productos ya no están disponibles');
    setCarrito((c) => [...c, ...lineas]);
    setRecienEnviado(null);
    setVerCarrito(true);
  };
  const puedeRepetir = (id: number) => {
    try { return !!JSON.parse(localStorage.getItem(`${clave}_rondas`) ?? '{}')[id]?.length; } catch { return false; }
  };
  // Mesa ocupada por otra cuenta y este teléfono aún no tiene la suya: ¿se suma o es cuenta aparte?
  const [grupo, setGrupo] = useState<{ unirse: number } | 'nueva' | null>(null);
  const tieneCuenta = misPedidos.some((p) => p.estado === 'aceptado');
  const otrasCuentas = tieneCuenta ? [] : (carta?.cuentas_abiertas ?? []);
  const falta = otrasCuentas.length > 0 && !grupo ? 'elegir' : grupo === 'nueva' && !nombre.trim() ? 'nombre' : null;
  // «Pedir la cuenta»: le llega a caja / barra al instante
  const [cuenta, setCuenta] = useState<{ cargando: boolean; mensaje: string | null; error: boolean }>({ cargando: false, mensaje: null, error: false });
  const [verCuenta, setVerCuenta] = useState(false);
  // «Llamar al mesero»: le suena en su teléfono con el número de la mesa
  const [llamando, setLlamando] = useState(false);
  const [llamada, setLlamada] = useState<{ texto: string; error: boolean } | null>(null);
  const llamar = async () => {
    setLlamando(true);
    try {
      await api(`${token}/llamar`, { motivo: 'Necesito algo' });
      setLlamada({ texto: '🔔 Listo: ya le avisamos a tu mesero. En un momento viene.', error: false });
    } catch (e) {
      setLlamada({ texto: (e as Error).message, error: true });
    } finally {
      setLlamando(false);
      setTimeout(() => setLlamada(null), 6000);
    }
  };
  const cargarCuenta = useCallback(() => api<DatosCuenta>(`${token}/cuenta?ids=${leerIds().join(',')}`), [token, leerIds]);
  const enviar = async () => {
    setEnviando(true);
    setErrorEnvio(null);
    try {
      const p = await api<MiPedido & { ids?: number[]; pedidos?: MiPedido[] }>(`${token}/pedidos`, {
        nombre_cliente: nombre.trim() || null,
        nota: nota.trim() || null,
        items: carrito.map((b) => ({ variante_id: b.variante.id, cantidad: b.cantidad, notas: b.notas || null, sin: b.sin, porciones: b.porciones ?? [], adicionales: b.adicionales, seleccion: b.seleccion })),
        previos: leerIds(),
        unirse_a: grupo && grupo !== 'nueva' ? grupo.unirse : null,
        cuenta_nueva: grupo === 'nueva',
        whatsapp: avisarWa && whatsapp.trim() ? whatsapp.trim() : null,
      });
      try {
        // Si llevaba licor, llegan dos pedidos (comida y licor por separado): se siguen los dos
        localStorage.setItem(clave, JSON.stringify([...(p.ids ?? [p.id]), ...leerIds()].slice(0, 20)));
        if (nombre.trim()) localStorage.setItem('mamba_qr_nombre', nombre.trim());
        if (avisarWa && whatsapp.trim()) localStorage.setItem('mamba_qr_whatsapp', whatsapp.trim());
        // Lo pedido, para «Pedir lo mismo otra vez» con un toque
        const rondas = JSON.parse(localStorage.getItem(`${clave}_rondas`) ?? '{}');
        rondas[p.id] = carrito.map((b) => ({ v: b.variante.id, c: b.cantidad, n: b.notas, s: b.sin, po: b.porciones ?? [], a: b.adicionales, se: b.seleccion, u: b.unitario, d: b.detalle }));
        const ids = Object.keys(rondas).map(Number).sort((a, b) => b - a).slice(0, 10);
        localStorage.setItem(`${clave}_rondas`, JSON.stringify(Object.fromEntries(ids.map((i) => [i, rondas[i]]))));
      } catch { /* sin almacenamiento: igual se ve el estado mientras la página siga abierta */ }
      setMisPedidos((m) => [...(p.pedidos ?? [p]), ...m]);
      setCarrito([]);
      setNota('');
      setVerCarrito(false);
      setConfirmar(false);
      setGrupo(null);
      setRecienEnviado(p.id);
      setAvisoWa(avisarWa && whatsapp.trim() ? whatsapp.trim() : null);
    } catch (e) {
      setErrorEnvio((e as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  // ------------------------------------------------------------------ Pantallas de carga / error
  if (error) {
    return (
      <main className="grid min-h-dvh place-items-center bg-void px-6 text-center">
        <div>
          <XCircle size={48} className="mx-auto text-red-300" />
          <p className="mt-4 font-display text-2xl text-ivory">No pudimos abrir la carta</p>
          <p className="mt-2 text-smoke">{error}</p>
          <Boton variante="oro" tam="lg" className="mt-6" onClick={() => location.reload()}>Intentar de nuevo</Boton>
        </div>
      </main>
    );
  }
  if (!carta) {
    return (
      <main className="grid min-h-dvh place-items-center bg-void">
        <div className="text-center">
          <img src="/brand/logo.webp" alt="" className="mx-auto h-20 w-20 animate-pulse rounded-full ring-1 ring-gold/40" />
          <p className="mt-4 flex items-center gap-2 text-sm text-smoke"><Loader2 size={15} className="animate-spin text-gold" /> Abriendo la carta…</p>
        </div>
      </main>
    );
  }

  const seguimiento = recienEnviado ? misPedidos.find((p) => p.id === recienEnviado) : null;

  return (
    <main className="min-h-dvh bg-void pb-32 text-ivory">
      {/* ------------------------------------------------------------ Cabecera */}
      <header className="sticky top-0 z-30 border-b border-gold/15 bg-[#020a07]/95 backdrop-blur-xl">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 pt-[max(env(safe-area-inset-top),12px)] pb-3">
          <img src="/brand/logo.webp" alt="" className="h-11 w-11 shrink-0 rounded-full ring-1 ring-gold/40" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-lg leading-tight">{carta.local.nombre}</p>
            <p className="text-xs text-smoke">Carta digital · pide desde tu mesa</p>
          </div>
          <button onClick={llamar} disabled={llamando} className="grid h-12 shrink-0 place-items-center rounded-2xl border border-gold/30 px-2.5 text-gold-light active:bg-gold/10 disabled:opacity-50" aria-label="Llamar al mesero">
            {llamando ? <Loader2 size={18} className="animate-spin" /> : <BellRing size={18} />}
            <span className="text-[9px] leading-none">Mesero</span>
          </button>
          <div className="shrink-0 rounded-2xl border border-gold/40 bg-gold/10 px-3 py-1.5 text-center">
            <p className="text-[9px] tracking-widest text-gold uppercase">{carta.mesa.lugar.startsWith('Mesa') ? 'Mesa' : 'Tu lugar'}</p>
            <p className="font-display text-xl leading-none text-gold-light">{carta.mesa.lugar.startsWith('Mesa') ? carta.mesa.numero : carta.mesa.lugar}</p>
          </div>
        </div>
        <div className="mx-auto max-w-3xl space-y-2 px-4 pb-3">
          <label className="relative block">
            <Search size={16} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-smoke" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="¿Qué se te antoja?" className="!h-11 pl-10" />
            {q && <button onClick={() => setQ('')} className="absolute top-1/2 right-2 grid h-8 w-8 -translate-y-1/2 place-items-center text-smoke" aria-label="Limpiar"><X size={15} /></button>}
          </label>
          {/* Lo que está pidiendo ahora, siempre a la vista: un toque abre el detalle */}
          {(() => {
            const activo = misPedidos.find(enCurso);
            if (!activo) return null;
            const e = etapa(activo);
            return (
              <button onClick={() => setRecienEnviado(activo.id)} className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm ${e >= 3 ? 'bg-venom/20 text-venom' : 'bg-gold/15 text-gold-light'}`}>
                {e === 2 ? <Flame size={16} className="animate-pulse" /> : e === 3 ? <BellRing size={16} className="animate-bounce" /> : <Clock size={16} className={e === 0 ? 'animate-pulse' : ''} />}
                <span className="font-semibold">Tu pedido: {ETAPAS[e]}</span>
                <span className="ml-auto flex gap-0.5">{ETAPAS.map((n, k) => <span key={n} className={`h-1.5 w-4 rounded-full ${k <= e ? 'bg-current' : 'bg-white/15'}`} />)}</span>
              </button>
            );
          })()}
          <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
            <button onClick={() => setCatId('todas')} className={`h-10 shrink-0 rounded-full px-4 text-sm ${catId === 'todas' ? 'bg-gold font-semibold text-void' : 'border border-gold/20 text-smoke'}`}>Todo</button>
            {carta.categorias.map((c) => (
              <button key={c.id} onClick={() => { setCatId(c.id); setQ(''); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                className={`h-10 shrink-0 rounded-full px-4 text-sm whitespace-nowrap ${catId === c.id ? 'bg-gold font-semibold text-void' : 'border border-gold/20 text-smoke'}`}>
                {c.icono} {c.nombre}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-3xl px-4">
        {!puedePedir && (
          <p className="mt-4 rounded-2xl border border-sky-400/30 bg-sky-400/10 px-4 py-3 text-sm text-sky-100">
            Mira la carta con calma. Para pedir, llama a tu mesero y con gusto te atiende.
          </p>
        )}

        {/* ------------------------------------------------------------ Mis pedidos */}
        {misPedidos.length > 0 && (
          <section className="mt-4 space-y-2">
            {misPedidos.slice(0, 3).map((p) => <EstadoPedido key={p.id} p={p} onRepetir={puedePedir && p.estado === 'aceptado' && puedeRepetir(p.id) ? () => repetir(p.id) : undefined} />)}
          </section>
        )}

        {/* ------------------------------------------------------------ Pedir la cuenta (arriba solo si ya consumió; siempre al final de la carta) */}
        {misPedidos.some((p) => p.estado === 'aceptado') && <div className="mt-3">
          {cuenta.mensaje ? (
            <p className={`rounded-2xl border px-4 py-3 text-sm ${cuenta.error ? 'border-red-400/30 bg-red-500/10 text-red-200' : 'border-venom/40 bg-emerald/30 text-venom'}`}>{cuenta.mensaje}</p>
          ) : (
            <button onClick={() => setVerCuenta(true)} disabled={cuenta.cargando}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-gold/30 text-sm text-gold-light active:bg-gold/10 disabled:opacity-50">
              {cuenta.cargando ? <Loader2 size={16} className="animate-spin" /> : <Receipt size={16} />} Ver mi cuenta y pagar
            </button>
          )}
        </div>}

        {/* ------------------------------------------------------------ Lo más pedido: un toque y al pedido */}
        {!q.trim() && catId === 'todas' && populares.length > 0 && (
          <section className="mt-5">
            <h2 className="mb-2 flex items-center gap-2 font-display text-xl text-gold-light"><Star size={18} className="fill-gold text-gold" /> Lo más pedido</h2>
            <div className="no-scrollbar -mx-4 flex snap-x gap-2.5 overflow-x-auto px-4 pb-1">
              {populares.map(({ producto: p, categoria }) => {
                const v = p.variantes[0];
                const n = enCarrito(p);
                const sinStock = agotado(p);
                return (
                  <button key={p.id} disabled={!puedePedir || sinStock} onClick={() => (p.variantes.length > 1 && simple(p, categoria) ? sumarVariante(p, categoria, v) : sumar(p, categoria))}
                    className={`relative flex w-36 shrink-0 snap-start flex-col overflow-hidden rounded-2xl border text-left transition active:scale-[.97] ${n ? 'border-gold bg-gold/10' : 'border-gold/15 bg-[#06140f]'} ${sinStock ? 'opacity-45' : ''}`}>
                    <Foto p={p} categoria={categoria} className="h-24 w-full" />
                    <span className="flex flex-1 flex-col p-2.5">
                      <span className="line-clamp-2 text-sm leading-tight font-medium">{p.nombre}</span>
                      <span className="mt-auto pt-1 font-display text-base text-gold-light">{dinero(v.precios[moneda], moneda)}</span>
                    </span>
                    {puedePedir && !sinStock && (
                      <span className="absolute top-2 right-2 grid h-9 w-9 place-items-center rounded-full bg-gold text-void shadow-lg">
                        {n ? <b className="text-sm">{n}</b> : <Plus size={18} />}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* ------------------------------------------------------------ Carta */}
        {productos.map(({ categoria, productos: lista }) => (
          <section key={categoria.id} className="mt-6">
            <h2 className="mb-2 flex items-center gap-2 font-display text-xl text-gold-light">
              <span>{categoria.icono}</span> {categoria.nombre}
            </h2>
            <ul className="space-y-2">
              {lista.map((p) => {
                const sinStock = agotado(p);
                const n = enCarrito(p);
                const rapido = esRapido(p);
                const conOpciones = categoria.adicionales.length > 0 || p.variantes.some((v) => v.removibles.length || v.ajustables?.length);
                // Varias presentaciones sin opciones (Botella · Media · Trago): un botón por presentación, sin abrir nada
                const enLinea = p.variantes.length > 1 && simple(p, categoria);
                return (
                  <li key={p.id}>
                    <div className={`rounded-2xl border p-3 transition ${n ? 'border-gold/60 bg-gold/10' : 'border-gold/10 bg-[#06140f]'} ${sinStock ? 'opacity-45' : ''}`}>
                      <div className="flex items-center gap-3">
                        {p.imagen_url && <Foto p={p} categoria={categoria} className="h-16 w-16 shrink-0 rounded-xl" />}
                        <button className="min-w-0 flex-1 text-left" disabled={!puedePedir || sinStock || enLinea} onClick={() => sumar(p, categoria)}>
                          <p className="leading-tight font-medium">{p.nombre}</p>
                          {p.descripcion && <p className="mt-0.5 line-clamp-2 text-xs text-smoke">{p.descripcion}</p>}
                          {!enLinea && <p className="mt-1.5 font-display text-lg text-gold-light">{dinero(p.variantes[0].precios[moneda], moneda)}</p>}
                          {sinStock && <p className="text-xs text-red-300">Agotado por ahora</p>}
                          {p.variantes[0].seleccion && !sinStock && <p className="text-xs text-venom">Arma tu surtido</p>}
                          {!rapido && !enLinea && !p.variantes[0].seleccion && !sinStock && <p className="text-[11px] text-smoke">Toca para elegir opciones</p>}
                        </button>
                        {puedePedir && !sinStock && !enLinea && (
                          rapido && n > 0 ? (
                            <div className="flex shrink-0 items-center gap-1 rounded-full border border-gold/40 p-0.5">
                              <button onClick={() => { const l = carrito.find((b) => b.producto.id === p.id); if (l) cambiar(l.clave, -1); }} className="grid h-10 w-10 place-items-center rounded-full text-gold" aria-label="Uno menos"><Minus size={18} /></button>
                              <span className="w-6 text-center font-display text-lg leading-none tabular-nums">{n}</span>
                              <button onClick={() => sumar(p, categoria)} className="grid h-10 w-10 place-items-center rounded-full bg-gold text-void" aria-label="Uno más"><Plus size={18} /></button>
                            </div>
                          ) : (
                            <button onClick={() => sumar(p, categoria)} className="relative grid h-12 w-12 shrink-0 place-items-center rounded-full bg-gold text-void shadow-lg shadow-gold/20 active:scale-95" aria-label={`Agregar ${p.nombre}`}>
                              <Plus size={22} />
                              {n > 0 && <span className="absolute -top-1 -right-1 grid h-5 min-w-5 place-items-center rounded-full bg-venom px-1 text-[11px] font-bold text-void">{n}</span>}
                            </button>
                          )
                        )}
                      </div>
                      {puedePedir && !sinStock && (rapido || enLinea) && conOpciones && (
                        <button onClick={() => setConfig({ producto: p, categoria })} className="mt-1 text-xs text-gold/90 underline-offset-2 active:underline">
                          + opciones{categoria.adicionales.length ? ` (${categoria.adicionales.slice(0, 2).map((a) => a.nombre.toLowerCase()).join(', ')}${categoria.adicionales.length > 2 ? '…' : ''})` : ''}
                        </button>
                      )}
                      {enLinea && (
                        <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                          {p.variantes.map((v) => {
                            const nv = carrito.filter((b) => b.variante.id === v.id).reduce((t, b) => t + b.cantidad, 0);
                            const vAgotada = v.disponibles === 0;
                            return (
                              <button key={v.id} disabled={!puedePedir || sinStock || vAgotada} onClick={() => sumarVariante(p, categoria, v)}
                                className={`relative flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition active:scale-[.97] disabled:opacity-40 ${nv ? 'border-gold bg-gold/15' : 'border-gold/25 hover:border-gold/60'}`}>
                                <span className="min-w-0">
                                  <span className="block truncate text-sm">{v.presentacion}</span>
                                  <span className="block font-display text-base text-gold-light">{dinero(v.precios[moneda], moneda)}</span>
                                </span>
                                {nv > 0 ? <span className="grid h-7 min-w-7 place-items-center rounded-full bg-gold px-1.5 text-sm font-bold text-void">{nv}</span> : <Plus size={18} className="shrink-0 text-gold" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {!productos.length && <p className="py-16 text-center text-smoke">No encontramos “{q}” en la carta.</p>}
        <div className="mt-8">
          {cuenta.mensaje ? (
            <p className={`rounded-2xl border px-4 py-3 text-sm ${cuenta.error ? 'border-red-400/30 bg-red-500/10 text-red-200' : 'border-venom/40 bg-emerald/30 text-venom'}`}>{cuenta.mensaje}</p>
          ) : (
            <button onClick={() => setVerCuenta(true)} disabled={cuenta.cargando}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-gold/30 text-sm text-gold-light active:bg-gold/10 disabled:opacity-50">
              {cuenta.cargando ? <Loader2 size={16} className="animate-spin" /> : <Receipt size={16} />} ¿Ya terminaste? Ver mi cuenta y pagar
            </button>
          )}
        </div>
        <p className="mt-10 text-center text-[11px] text-smoke/70">Precios en {moneda}. Tu pedido lo confirma la barra antes de prepararlo.</p>
      </div>

      {agregado && (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4">
          <p className="rounded-full bg-venom px-4 py-2 text-sm font-semibold text-void shadow-xl">✓ Agregado: {agregado}</p>
        </div>
      )}

      {/* ------------------------------------------------------------ Barra inferior */}
      {unidades > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-gold/30 bg-[#020a07]/95 p-3 pb-[max(env(safe-area-inset-bottom),12px)] backdrop-blur-xl">
          <button onClick={() => setVerCarrito(true)} className="mx-auto flex h-14 w-full max-w-3xl items-center gap-3 rounded-2xl bg-gold px-4 font-semibold text-void active:scale-[.99]">
            <span className="grid h-9 min-w-9 place-items-center rounded-full bg-void/20 px-2 font-display text-lg">{unidades}</span>
            <span className="flex-1 text-left">Revisar y enviar pedido</span>
            <span className="font-display text-xl">{dinero(total, moneda)}</span>
          </button>
        </div>
      )}

      {/* ------------------------------------------------------------ Mi pedido */}
      {verCarrito && (
        <Modal titulo="Tu pedido" subtitulo={`${carta.mesa.lugar}${carta.mesa.zona ? ` · ${carta.mesa.zona}` : ''}`} onCerrar={() => { setVerCarrito(false); setConfirmar(false); }} ancho="max-w-lg"
          pie={
            <div className="w-full space-y-2">
              {errorEnvio && <p className="rounded-xl bg-red-500/15 px-3 py-2 text-sm text-red-200">{errorEnvio}</p>}
              {falta && carrito.length > 0 && <p className="text-center text-sm text-sky-200">{falta === 'elegir' ? 'Arriba: dinos si te sumas a la cuenta de la mesa o es cuenta aparte.' : 'Escribe tu nombre para abrir tu cuenta aparte.'}</p>}
              {/* Un toque más para corroborar: «¿Está todo bien?» antes de mandarlo a la barra */}
              {confirmar ? (
                <>
                  <p className="text-center text-sm text-gold-light">¿Está todo bien? Revisa tu pedido arriba.</p>
                  <div className="grid grid-cols-[auto_1fr] gap-2">
                    <Boton tam="lg" className="!h-14" onClick={() => setConfirmar(false)}>Corregir</Boton>
                    <Boton variante="oro" tam="lg" className="!h-14 !text-base" cargando={enviando} disabled={!!falta} onClick={enviar}>
                      <Send size={19} /> Sí, enviar · {dinero(total, moneda)}
                    </Boton>
                  </div>
                </>
              ) : (
                <Boton variante="oro" tam="lg" className="w-full !h-14 !text-base" disabled={!carrito.length || !!falta} onClick={() => setConfirmar(true)}>
                  <Send size={19} /> Enviar a la barra · {dinero(total, moneda)}
                </Boton>
              )}
            </div>
          }>
          {!carrito.length ? <p className="py-8 text-center text-smoke">Tu pedido está vacío.</p> : (
            <div className="space-y-5">
              {otrasCuentas.length > 0 && (
                <section className={`rounded-2xl border-2 p-3 ${grupo ? 'border-gold/30' : 'border-sky-400/60 bg-sky-400/5'}`}>
                  <p className="text-sm font-medium text-sky-100">
                    {otrasCuentas.length === 1
                      ? <>Esta mesa ya tiene una cuenta abierta a nombre de <b className="text-ivory">«{otrasCuentas[0].nombre}»</b> (desde hace {otrasCuentas[0].minutos < 60 ? `${otrasCuentas[0].minutos} min` : `${Math.floor(otrasCuentas[0].minutos / 60)} h`}). ¿Estás con ellos?</>
                      : <>Esta mesa tiene varias cuentas abiertas. ¿Con quién estás?</>}
                  </p>
                  <div className="mt-2 grid gap-2">
                    {otrasCuentas.map((c) => (
                      <button key={c.id} onClick={() => setGrupo({ unirse: c.id })}
                        className={`rounded-xl border-2 px-3 py-2.5 text-left text-sm ${grupo && grupo !== 'nueva' && grupo.unirse === c.id ? 'border-gold bg-gold/15' : 'border-gold/20'}`}>
                        Sí, estoy con <b>«{c.nombre}»</b>: sumar a su cuenta
                      </button>
                    ))}
                    <button onClick={() => setGrupo('nueva')}
                      className={`rounded-xl border-2 px-3 py-2.5 text-left text-sm ${grupo === 'nueva' ? 'border-gold bg-gold/15' : 'border-gold/20'}`}>
                      No, somos clientes nuevos: <b>cuenta aparte</b>
                    </button>
                  </div>
                </section>
              )}
              <ul className="space-y-2">
                {carrito.map((b) => {
                  const cocina = carta.categorias.find((c) => c.productos.some((p) => p.id === b.producto.id))?.estacion === 'cocina';
                  return (
                    <li key={b.clave} className="rounded-2xl border border-gold/10 bg-void/40 p-3">
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="leading-tight font-medium">{b.producto.nombre}{b.producto.variantes.length > 1 && <span className="font-normal text-smoke"> · {b.variante.presentacion}</span>}</p>
                          <p className={`mt-0.5 inline-flex items-center gap-1 text-[11px] ${cocina ? 'text-gold' : 'text-venom'}`}>{cocina ? <ChefHat size={12} /> : <Martini size={12} />} {cocina ? 'Sale de cocina' : 'Sale de barra'}</p>
                          {b.detalle.map((d) => <p key={d} className={`text-xs ${d.startsWith('SIN') ? 'text-red-300' : d.startsWith('+') ? 'text-venom' : 'text-smoke'}`}>{d}</p>)}
                          {b.notas && <p className="text-xs text-smoke">📝 {b.notas}</p>}
                        </div>
                        <p className="font-display text-lg text-gold-light tabular-nums">{dinero(b.unitario * b.cantidad, moneda)}</p>
                      </div>
                      <div className="mt-2 flex items-center rounded-full border border-gold/25 w-fit">
                        <button onClick={() => cambiar(b.clave, -1)} className="grid h-11 w-11 place-items-center rounded-full text-gold" aria-label="Uno menos">{b.cantidad === 1 ? <Trash2 size={17} className="text-red-300" /> : <Minus size={18} />}</button>
                        <span className="w-8 text-center font-display text-xl tabular-nums">{b.cantidad}</span>
                        <button onClick={() => cambiar(b.clave, 1)} disabled={b.variante.disponibles != null && b.cantidad >= b.variante.disponibles} className="grid h-11 w-11 place-items-center rounded-full text-gold disabled:opacity-30" aria-label="Uno más"><Plus size={18} /></button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div>
                <p className="mb-1.5 text-xs tracking-wider text-gold uppercase">¿A nombre de quién?{grupo === 'nueva' && <span className="text-sky-200 normal-case"> · necesario para tu cuenta aparte</span>}</p>
                <Input value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder={grupo === 'nueva' ? 'Tu nombre' : 'Tu nombre (opcional)'} maxLength={60}
                  className={`!h-12 ${falta === 'nombre' ? '!border-sky-400' : ''}`} />
              </div>
              <div className={`rounded-2xl border p-3 ${avisarWa ? 'border-venom/40 bg-emerald/20' : 'border-gold/15'}`}>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={avisarWa} onChange={(e) => setAvisarWa(e.target.checked)} className="h-5 w-5 accent-[#3ddc84]" />
                  <MessageCircle size={16} className="text-venom" />
                  <span><b>Avísame por WhatsApp</b> cuando esté listo</span>
                </label>
                {avisarWa && (
                  <>
                    <Input type="tel" inputMode="tel" autoComplete="tel" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="Tu número, ej. 300 123 4567" maxLength={20} className="mt-2 !h-12" />
                    <p className="mt-1 text-[11px] text-smoke">Te escribimos «confirmado», «preparando» y «¡listo!». No tienes que quedarte en esta página. Solo usamos tu número para avisarte de tu pedido.</p>
                  </>
                )}
              </div>
              <div>
                <p className="mb-1.5 text-xs tracking-wider text-gold uppercase">Algo más que debamos saber</p>
                <Input value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Bien frías, con limón, traer 4 vasos…" maxLength={200} className="!h-12" />
              </div>
              <p className="text-center text-xs text-smoke">La barra confirma tu pedido y te lo llevan a la mesa. Se paga al final con tu cuenta.</p>
            </div>
          )}
        </Modal>
      )}

      {/* ------------------------------------------------------------ Seguimiento justo después de enviar */}
      {llamada && (
        <div className={`fixed inset-x-4 top-24 z-50 mx-auto max-w-md rounded-2xl border px-4 py-3 text-center text-sm shadow-2xl ${llamada.error ? 'border-red-400/40 bg-[#2a0c0c] text-red-200' : 'border-venom/40 bg-[#062218] text-venom'}`} role="status">
          {llamada.texto}
        </div>
      )}
      {seguimiento && (
        <Modal titulo={seguimiento.estado === 'pendiente' ? '¡Pedido enviado!' : seguimiento.estado === 'aceptado' ? ETAPAS[etapa(seguimiento)] : 'No pudimos tomar tu pedido'} onCerrar={() => setRecienEnviado(null)} ancho="max-w-md"
          pie={<Boton variante="oro" tam="lg" className="w-full" onClick={() => setRecienEnviado(null)}>{seguimiento.estado === 'rechazado' ? 'Entendido' : 'Seguir viendo la carta'}</Boton>}>
          <div className="py-4 text-center">
            {seguimiento.estado === 'pendiente' && (
              <>
                <span className="relative mx-auto grid h-20 w-20 place-items-center rounded-full bg-gold/15"><Loader2 size={40} className="animate-spin text-gold" /></span>
                <p className="mt-4 text-lg">La barra está revisando tu pedido</p>
                <p className="mt-1 text-sm text-smoke">Esta pantalla se actualiza sola. No hace falta enviarlo otra vez.</p>
              </>
            )}
            {misPedidos.some((x) => x.con_licor && x.estado === 'pendiente') && (
              <p className="mt-4 rounded-2xl border border-gold/30 bg-gold/10 px-3 py-2.5 text-sm text-gold-light">🍾 Las bebidas con alcohol las confirma tu mesero en la mesa. Lo demás ya va en camino.</p>
            )}
            {seguimiento.estado === 'aceptado' && <Seguimiento p={seguimiento} grande />}
            {avisoWa && seguimiento.estado !== 'rechazado' && (
              <p className="mt-4 flex items-start gap-2 rounded-2xl border border-venom/30 bg-emerald/20 px-3 py-2.5 text-left text-sm text-venom">
                <MessageCircle size={17} className="mt-0.5 shrink-0" />
                <span>Te avisamos por WhatsApp al <b>{avisoWa}</b> cuando esté listo. Puedes cerrar esta página tranquilo.</span>
              </p>
            )}
            {seguimiento.estado === 'rechazado' && (
              <>
                <span className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-red-500/15"><XCircle size={44} className="text-red-300" /></span>
                <p className="mt-4 text-lg">{seguimiento.motivo}</p>
                <p className="mt-1 text-sm text-smoke">Puedes pedir otra cosa o llamar a tu mesero.</p>
              </>
            )}
          </div>
        </Modal>
      )}

      {verCuenta && (
        <PagarCuentaQR cargar={cargarCuenta} onCerrar={() => setVerCuenta(false)}
          avisar={async (pago) => { await api(`${token}/cuenta`, { pago, previos: leerIds() }); setCuenta({ cargando: false, mensaje: 'Listo: ya avisamos que pediste la cuenta. En un momento te la llevan.', error: false }); }} />
      )}

      {config && (
        <Configurador
          key={config.producto.id}
          publico
          producto={config.producto} categoria={config.categoria} moneda={moneda} asientos={0} asientoInicial={null}
          onCerrar={() => setConfig(null)}
          onAgregar={(b) => { setCarrito((c) => [...c, b]); setConfig(null); setAgregado(b.producto.nombre); }}
        />
      )}
    </main>
  );
}

/** Barra de progreso del pedido y el estado de cada producto: cambia sola mientras lo preparan */
function Seguimiento({ p, grande = false }: { p: MiPedido; grande?: boolean }) {
  const e = etapa(p);
  const mensaje = ['La barra está revisando tu pedido', 'Confirmado: entró a la cocina y la barra', 'Lo están preparando', '¡Listo! Ya te lo llevan a la mesa', 'Entregado. ¡Disfruta!'][e];
  return (
    <div className={grande ? 'text-left' : ''}>
      <p className={`mb-3 flex items-center gap-2 ${grande ? 'justify-center text-lg' : 'text-sm font-medium'} ${e >= 3 ? 'text-venom' : 'text-gold-light'}`}>
        {e === 2 ? <Flame size={grande ? 22 : 16} className="animate-pulse" /> : e === 3 ? <BellRing size={grande ? 22 : 16} className="animate-bounce" /> : e === 4 ? <Check size={grande ? 22 : 16} /> : <Clock size={grande ? 22 : 16} />}
        {mensaje}
      </p>
      {/* Pasos */}
      <div className="flex items-center gap-1">
        {ETAPAS.map((n, k) => (
          <div key={n} className="flex flex-1 flex-col items-center gap-1">
            <div className={`h-1.5 w-full rounded-full transition-all duration-700 ${k <= e ? (e >= 3 ? 'bg-venom' : 'bg-gold') : 'bg-white/10'} ${k === e && e < 4 ? 'animate-pulse' : ''}`} />
            <span className={`text-[10px] ${k === e ? 'font-semibold text-ivory' : k < e ? 'text-smoke' : 'text-smoke/50'}`}>{n}</span>
          </div>
        ))}
      </div>
      {/* Cada producto */}
      {(p.items ?? []).length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {p.items!.map((i, k) => (
            <li key={k} className="flex items-center gap-2 text-sm">
              {i.estacion === 'cocina' ? <ChefHat size={13} className="shrink-0 text-gold" /> : <Martini size={13} className="shrink-0 text-venom" />}
              <span className="min-w-0 flex-1 truncate text-ivory/90">{Number(i.cantidad)}× {i.nombre}</span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${TEXTO_ITEM[i.estado].clase}`}>{TEXTO_ITEM[i.estado].texto}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EstadoPedido({ p, onRepetir }: { p: MiPedido; onRepetir?: () => void }) {
  const est = {
    pendiente: { icono: <Clock size={16} />, texto: 'Esperando confirmación de la barra', clase: 'border-gold/40 bg-gold/10 text-gold-light' },
    aceptado: { icono: <Check size={16} />, texto: 'Confirmado · en preparación', clase: 'border-venom/40 bg-emerald/30 text-venom' },
    rechazado: { icono: <XCircle size={16} />, texto: p.motivo ? `No se tomó: ${p.motivo}` : 'No se pudo tomar', clase: 'border-red-400/30 bg-red-500/10 text-red-200' },
  }[p.estado];
  const unidades = p.resumen.reduce((s, l) => s + l.cantidad, 0);
  if (p.estado === 'aceptado')
    return (
      <div className={`rounded-2xl border px-3 py-3 ${etapa(p) >= 3 ? 'border-venom/40 bg-emerald/20' : 'border-gold/30 bg-gold/5'}`}>
        <Seguimiento p={p} />
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-[11px] text-smoke">Pedido de las {hora(p.creado_en)}</p>
          {onRepetir && (
            <button onClick={onRepetir} className="inline-flex h-9 items-center gap-1.5 rounded-full border border-gold/40 px-3 text-xs font-semibold text-gold-light active:bg-gold/15">
              <Repeat size={14} /> Pedir lo mismo otra vez
            </button>
          )}
        </div>
      </div>
    );
  return (
    <div className={`flex items-center gap-3 rounded-2xl border px-3 py-2.5 ${est.clase}`}>
      <span className={p.estado === 'pendiente' ? 'animate-pulse' : ''}>{est.icono}</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{est.texto}</p>
        <p className="truncate text-xs text-ivory/70"><ShoppingBag size={11} className="mr-1 inline" />{unidades} {unidades === 1 ? 'producto' : 'productos'} · {p.resumen.map((l) => `${l.cantidad} ${l.nombre}`).join(', ')} · {hora(p.creado_en)}</p>
      </div>
    </div>
  );
}

/** Foto del producto; si no tiene, el emoji de su categoría sobre un fondo de marca */
function Foto({ p, categoria, className = '' }: { p: ProductoCat; categoria: CategoriaCat; className?: string }) {
  return p.imagen_url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={p.imagen_url} alt="" loading="lazy" className={`object-cover ${className}`} />
  ) : (
    <span className={`grid place-items-center bg-gradient-to-br from-emerald/40 to-void text-4xl ${className}`}>{categoria.icono ?? '🍽️'}</span>
  );
}
