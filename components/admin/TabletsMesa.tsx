'use client';

import { useState } from 'react';
import { BatteryCharging, BatteryLow, BatteryMedium, Film, Plus, Tablet, Trash2, Wifi, WifiOff } from 'lucide-react';
import { Boton, Campo, Input, Insignia, Interruptor, Tarjeta, useAvisos, useDatos } from '@/components/admin/ui';
import { adm } from '@/lib/admin/api';

type TabletFila = {
  id: number; nombre: string | null; mesa_id: number; mesa_numero: number; mesa_tipo: string; zona: string | null;
  ultima_conexion: string | null; bateria: number | null; cargando: boolean | null; version: string | null; en_linea: boolean; creada_por: string | null;
};
type Video = { id: number; youtube_id: string; titulo: string; canal: string | null; orden: number; activo: boolean; error: string | null };

const hace = (iso: string | null) => {
  if (!iso) return 'nunca';
  const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'ahora';
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  return h < 24 ? `hace ${h} h` : `hace ${Math.floor(h / 24)} d`;
};

/** Configuración → Tablets de mesa: estado de cada tablet, PIN del personal, licor y videos para niños */
export function TabletsMesa({ ajustes, onAjuste }: { ajustes: Record<string, any>; onAjuste: (k: string, v: unknown) => Promise<void> }) {
  const tablets = useDatos<TabletFila[]>('/tablets', 30_000);
  const videos = useDatos<Video[]>('/tablets/videos');
  const avisos = useAvisos();
  const [pin, setPin] = useState(String(ajustes.tablet_pin ?? ''));
  const [url, setUrl] = useState('');
  const [agregando, setAgregando] = useState(false);

  const desvincular = async (t: TabletFila) => {
    if (!confirm(`¿Desvincular la tablet de la ${t.mesa_tipo === 'barra' ? 'barra' : `mesa ${t.mesa_numero}`}? Dejará de funcionar hasta que la vuelvan a configurar.`)) return;
    try { await adm(`/tablets/${t.id}`, { method: 'DELETE' }); tablets.recargar(); avisos.ok('Tablet desvinculada'); } catch (e) { avisos.error(e); }
  };
  const agregar = async () => {
    setAgregando(true);
    try {
      const v = await adm<Video>('/tablets/videos', { method: 'POST', body: { url } });
      setUrl('');
      videos.recargar();
      avisos.ok(`Agregado: ${v.titulo}`);
    } catch (e) { avisos.error(e); } finally { setAgregando(false); }
  };
  const cambiarVideo = async (v: Video, cambios: Partial<Video> & { reintentar?: boolean }) => {
    try { await adm(`/tablets/videos/${v.id}`, { method: 'PATCH', body: cambios }); videos.recargar(); } catch (e) { avisos.error(e); }
  };
  const mover = async (i: number, d: -1 | 1) => {
    const lista = [...(videos.datos ?? [])];
    const j = i + d;
    if (j < 0 || j >= lista.length) return;
    [lista[i], lista[j]] = [lista[j], lista[i]];
    videos.setDatos(lista);
    await Promise.all(lista.map((v, k) => (v.orden !== k ? adm(`/tablets/videos/${v.id}`, { method: 'PATCH', body: { orden: k } }) : null))).catch((e) => avisos.error(e));
    videos.recargar();
  };
  const borrar = async (v: Video) => {
    if (!confirm(`¿Quitar «${v.titulo}» de la lista?`)) return;
    try { await adm(`/tablets/videos/${v.id}`, { method: 'DELETE' }); videos.recargar(); } catch (e) { avisos.error(e); }
  };

  return (
    <div className="space-y-5">
      <Tarjeta className="p-5">
        <h2 className="mb-1 font-display text-xl text-gold-light">Tablets en las mesas</h2>
        <p className="mb-4 text-sm text-smoke">
          Se instala la app <b>Mamba Mesa</b> en cada tablet. La primera vez, un gerente entra con su usuario en la tablet y elige la mesa. Desde ahí el cliente ve la carta, pide, llama al mesonero y pone videos para los niños.
        </p>
        {!tablets.datos?.length ? (
          <p className="rounded-xl border border-dashed border-gold/15 px-4 py-6 text-center text-sm text-smoke">Todavía no hay tablets vinculadas.</p>
        ) : (
          <ul className="divide-y divide-gold/10">
            {tablets.datos.map((t) => {
              const Bat = t.cargando ? BatteryCharging : (t.bateria ?? 100) < 25 ? BatteryLow : BatteryMedium;
              return (
                <li key={t.id} className="flex flex-wrap items-center gap-3 py-3">
                  <Tablet size={20} className="text-gold" />
                  <div className="min-w-40 flex-1">
                    <p className="font-medium">{t.mesa_tipo === 'barra' ? 'Barra' : `Mesa ${t.mesa_numero}`}{t.nombre ? <span className="text-smoke"> · {t.nombre}</span> : null}</p>
                    <p className="text-xs text-smoke">{t.zona ?? 'Sin zona'} · vinculada por {t.creada_por ?? '—'}{t.version ? ` · app ${t.version}` : ''}</p>
                  </div>
                  {t.en_linea ? <Insignia color="verde"><Wifi size={12} /> Conectada</Insignia> : <Insignia color="rojo"><WifiOff size={12} /> {hace(t.ultima_conexion)}</Insignia>}
                  {t.bateria != null && (
                    <Insignia color={t.cargando ? 'verde' : t.bateria < 25 ? 'rojo' : 'gris'}><Bat size={12} /> {t.bateria}%{t.cargando ? ' cargando' : ''}</Insignia>
                  )}
                  <button onClick={() => desvincular(t)} className="rounded-lg p-2 text-smoke hover:bg-red-500/10 hover:text-red-300" aria-label="Desvincular"><Trash2 size={16} /></button>
                </li>
              );
            })}
          </ul>
        )}
      </Tarjeta>

      <Tarjeta className="space-y-4 p-5">
        <h2 className="font-display text-xl text-gold-light">Reglas</h2>
        <Interruptor activo={!!ajustes.licor_aprueba_mesonero} onCambio={(v) => onAjuste('licor_aprueba_mesonero', v)}
          etiqueta={<span>El licor lo aprueba el mesonero <span className="text-smoke">— lo de categorías «con alcohol» (QR o tablet) espera su aprobación; la comida sigue su camino normal</span></span>} />
        <div className="flex flex-wrap items-end gap-3">
          <Campo etiqueta="PIN del personal" ayuda="Para salir de la app en la tablet o cambiarla de mesa (mantener presionado el logo). De 4 a 8 números." className="w-60">
            <Input inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))} />
          </Campo>
          <Boton variante="oro" disabled={pin.length < 4 || pin === String(ajustes.tablet_pin)} onClick={() => onAjuste('tablet_pin', pin)}>Guardar PIN</Boton>
        </div>
      </Tarjeta>

      <Tarjeta className="p-5">
        <h2 className="mb-1 flex items-center gap-2 font-display text-xl text-gold-light"><Film size={20} /> Videos para niños</h2>
        <p className="mb-4 text-sm text-smoke">
          Pega el enlace de un video de YouTube (de canales infantiles). Se ve dentro de la tablet con el reproductor oficial de YouTube; puede traer anuncios. Algunos canales no dejan ver sus videos fuera de YouTube: si pasa, la tablet lo salta solo y aquí lo verás marcado.
        </p>
        <div className="mb-4 flex flex-wrap gap-2">
          <Input className="min-w-64 flex-1" placeholder="https://www.youtube.com/watch?v=…" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && url.trim() && agregar()} />
          <Boton variante="oro" cargando={agregando} disabled={!url.trim()} onClick={agregar}><Plus size={16} /> Agregar</Boton>
        </div>
        {!videos.datos?.length ? (
          <p className="rounded-xl border border-dashed border-gold/15 px-4 py-6 text-center text-sm text-smoke">Sin videos todavía. En la tablet el botón «Videos para niños» no aparece hasta que agregues alguno.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {videos.datos.map((v, i) => (
              <li key={v.id} className={`flex gap-3 rounded-xl border border-gold/10 p-2 ${v.activo ? '' : 'opacity-50'}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`https://i.ytimg.com/vi/${v.youtube_id}/mqdefault.jpg`} alt="" className="h-16 w-28 shrink-0 rounded-lg object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-sm leading-snug">{v.titulo}</p>
                  <p className="truncate text-xs text-smoke">{v.canal}</p>
                  {v.error && (
                    <p className="mt-1 text-xs text-red-300">
                      ⚠ Una tablet no pudo reproducirlo: {v.error}. Si se repite, quítalo.{' '}
                      <button onClick={() => cambiarVideo(v, { reintentar: true })} className="underline hover:text-red-200">Ya revisé</button>
                    </p>
                  )}
                  <div className="mt-1 flex items-center gap-1 text-xs">
                    <Interruptor activo={v.activo} onCambio={(a) => cambiarVideo(v, { activo: a })} />
                    <button onClick={() => mover(i, -1)} disabled={i === 0} className="rounded px-1.5 text-smoke hover:text-gold disabled:opacity-30" aria-label="Subir">↑</button>
                    <button onClick={() => mover(i, 1)} disabled={i === videos.datos!.length - 1} className="rounded px-1.5 text-smoke hover:text-gold disabled:opacity-30" aria-label="Bajar">↓</button>
                    <button onClick={() => borrar(v)} className="ml-auto rounded p-1 text-smoke hover:text-red-300" aria-label="Quitar"><Trash2 size={14} /></button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Tarjeta>
    </div>
  );
}
