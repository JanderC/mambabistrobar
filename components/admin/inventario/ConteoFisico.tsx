'use client';

import { ClipboardCheck, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Boton, Cargando, ErrorCaja, Input, InputNum, Modal, useAvisos, useDatos } from '@/components/admin/ui';
import { adm } from '@/lib/admin/api';
import { type Moneda, dinero, numero } from '@/lib/admin/moneda';

type Fila = {
  id: number; nombre: string; unidad: string; area: string; stock: number; costo_unitario: number; moneda_costo: Moneda; categoria: string | null;
  vendido: number; merma: number; interno: number; entradas: number; ajustes: number; ultimo_conteo: string | null;
};
type Resultado = { contados: number; con_diferencia: number; filas: { nombre: string; unidad: string; diferencia: number; valor: number; moneda: Moneda }[] };

const NOMBRE: Record<string, string> = { cocina: 'cocina', barra: 'barra', general: 'bodega' };

/**
 * Conteo físico al cierre del turno: se cuenta lo que hay de verdad y el sistema muestra contra lo que
 * debería haber según lo vendido (con las porciones exactas de cada plato). La diferencia es la merma real.
 */
export function ConteoFisico({ area, onCerrar, onGuardado }: { area: string; onCerrar: () => void; onGuardado: () => void }) {
  const avisos = useAvisos();
  const datos = useDatos<Fila[]>(`/inventario/consumo?area=${area}`);
  const [contado, setContado] = useState<Record<number, number | null>>({});
  const [q, setQ] = useState('');
  const [nota, setNota] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [resultado, setResultado] = useState<Resultado | null>(null);

  const filas = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (datos.datos ?? []).filter((f) => !n || f.nombre.toLowerCase().includes(n));
  }, [datos.datos, q]);

  const contadas = (datos.datos ?? []).filter((f) => contado[f.id] != null);
  const dif = (f: Fila) => (contado[f.id] ?? Number(f.stock)) - Number(f.stock);
  const valorDif = contadas.reduce((s, f) => s + (f.moneda_costo === 'COP' ? dif(f) * Number(f.costo_unitario) : 0), 0);

  const guardar = async () => {
    setGuardando(true);
    try {
      const r = await adm<Resultado>('/inventario/conteo', {
        method: 'POST',
        body: { area, nota: nota.trim() || null, conteos: contadas.map((f) => ({ insumo_id: f.id, contado: contado[f.id] })) },
      });
      setResultado(r);
      onGuardado();
    } catch (e) {
      avisos.error(e);
    } finally {
      setGuardando(false);
    }
  };

  if (resultado) {
    const faltantes = resultado.filas.filter((f) => f.diferencia < 0);
    const sobrantes = resultado.filas.filter((f) => f.diferencia > 0);
    return (
      <Modal titulo="Conteo guardado" subtitulo={`${resultado.contados} insumos de ${NOMBRE[area] ?? area} contados`} onCerrar={onCerrar} ancho="max-w-lg"
        pie={<Boton variante="oro" onClick={onCerrar}>Listo</Boton>}>
        {!resultado.con_diferencia ? (
          <p className="rounded-2xl border border-venom/30 bg-emerald/20 p-4 text-center text-venom">✅ Todo cuadra: lo contado es igual a lo que dice el sistema.</p>
        ) : (
          <div className="space-y-3 text-sm">
            {faltantes.length > 0 && (
              <div className="rounded-2xl border border-red-400/30 bg-red-500/10 p-3">
                <p className="mb-1 font-semibold text-red-200">Faltó (merma, porciones de más o sin registrar)</p>
                {faltantes.map((f) => <p key={f.nombre} className="flex justify-between gap-2"><span>{f.nombre}</span><span className="tabular-nums">{numero(f.diferencia, 2)} {f.unidad} · {dinero(Math.abs(f.valor), f.moneda)}</span></p>)}
              </div>
            )}
            {sobrantes.length > 0 && (
              <div className="rounded-2xl border border-sky-400/30 bg-sky-500/10 p-3">
                <p className="mb-1 font-semibold text-sky-100">Sobró (porciones de menos o entradas sin registrar)</p>
                {sobrantes.map((f) => <p key={f.nombre} className="flex justify-between gap-2"><span>{f.nombre}</span><span className="tabular-nums">+{numero(f.diferencia, 2)} {f.unidad}</span></p>)}
              </div>
            )}
            <p className="text-xs text-smoke">El inventario quedó con lo contado. Cada diferencia quedó en el kardex como «ajuste» con tu nombre.</p>
          </div>
        )}
      </Modal>
    );
  }

  return (
    <Modal titulo={`Conteo físico de ${NOMBRE[area] ?? area}`} subtitulo="Cuenta lo que hay de verdad y escríbelo. Lo que dejes vacío no se toca." onCerrar={onCerrar} ancho="max-w-4xl"
      pie={
        <div className="flex w-full flex-wrap items-center gap-3">
          <p className="flex-1 text-sm">
            {contadas.length ? <><b>{contadas.length}</b> contados · diferencia <b className={valorDif < 0 ? 'text-red-300' : valorDif > 0 ? 'text-sky-200' : 'text-venom'}>{valorDif > 0 ? '+' : ''}{dinero(valorDif, 'COP')}</b></> : <span className="text-smoke">Escribe lo que contaste en cada insumo</span>}
          </p>
          <Boton variante="sutil" onClick={onCerrar}>Cancelar</Boton>
          <Boton variante="oro" disabled={!contadas.length} cargando={guardando} onClick={guardar}><ClipboardCheck size={16} /> Guardar conteo</Boton>
        </div>
      }>
      {datos.cargando ? <Cargando /> : datos.error ? <ErrorCaja mensaje={datos.error} onReintentar={datos.recargar} /> : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <label className="relative min-w-48 flex-1">
              <Search size={15} className="absolute top-1/2 left-3 -translate-y-1/2 text-smoke" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar insumo…" className="w-full pl-9" />
            </label>
            <div className="min-w-48 flex-1"><Input value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Nota (ej. cierre del sábado)" maxLength={200} /></div>
          </div>
          <p className="text-xs text-smoke">«Vendido hoy» es lo que salió según las recetas, con las porciones exactas que pidió cada cliente (1 rodaja de tomate, doble queso…). Si lo contado no cuadra, la diferencia es merma real.</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-left text-[11px] tracking-wider text-smoke uppercase">
                  <th className="p-2">Insumo</th><th className="p-2 text-right">Vendido hoy</th><th className="p-2 text-right">Sistema</th><th className="p-2">Contado</th><th className="p-2 text-right">Diferencia</th>
                </tr>
              </thead>
              <tbody>
                {filas.map((f) => {
                  const d = dif(f);
                  const hay = contado[f.id] != null;
                  return (
                    <tr key={f.id} className={`border-t border-white/5 ${hay && d < 0 ? 'bg-red-500/5' : hay && d > 0 ? 'bg-sky-500/5' : ''}`}>
                      <td className="p-2"><p className="font-medium">{f.nombre}</p><p className="text-[11px] text-smoke">{f.categoria ?? ''}{Number(f.merma) > 0 && ` · merma hoy ${numero(Number(f.merma), 1)}`}</p></td>
                      <td className="p-2 text-right text-smoke tabular-nums">{Number(f.vendido) ? `${numero(Number(f.vendido), 1)} ${f.unidad}` : '—'}</td>
                      <td className="p-2 text-right tabular-nums">{numero(Number(f.stock), 1)} {f.unidad}</td>
                      <td className="w-36 p-2"><InputNum valor={contado[f.id] ?? null} onCambio={(n) => setContado({ ...contado, [f.id]: n })} placeholder={f.unidad} className="!h-10" /></td>
                      <td className={`p-2 text-right font-medium tabular-nums ${!hay ? 'text-smoke' : d < 0 ? 'text-red-300' : d > 0 ? 'text-sky-200' : 'text-venom'}`}>
                        {!hay ? '—' : d === 0 ? '✓ cuadra' : `${d > 0 ? '+' : ''}${numero(d, 2)} ${f.unidad}`}
                        {hay && d !== 0 && f.moneda_costo === 'COP' && Number(f.costo_unitario) > 0 && <span className="block text-[11px] font-normal">{dinero(d * Number(f.costo_unitario), 'COP')}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!filas.length && <p className="py-8 text-center text-smoke">No hay insumos activos en {NOMBRE[area] ?? area}.</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}
