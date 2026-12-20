// Draws a composition of contracts/composition.schema.json with a closed set of
// components: the JSON never becomes code, CSS or a URL. `media` gives the file
// of each asset identifier, under a name the agent chose.
import { Audio, Video } from '@remotion/media';
import { AbsoluteFill, Easing, Freeze, Img, Sequence, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

const CLAMP = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' };
const EASINGS = {
  linear: Easing.linear, 'ease-in': Easing.in(Easing.ease),
  'ease-out': Easing.out(Easing.ease), 'ease-in-out': Easing.inOut(Easing.ease),
};

export const durationOf = ({ scenes }) => Math.max(1, scenes.reduce(
  (total, scene, i) => total + scene.durationFrames - (i < scenes.length - 1 ? scene.transition.durationFrames : 0), 0));

function animationStyle(animation, frame, length) {
  if (!animation || animation.type === 'none' || animation.durationFrames === 0) return {};
  const [kind, direction] = animation.type.split('-');
  const range = direction === 'in' ? [0, animation.durationFrames] : [length - animation.durationFrames, length];
  const t = interpolate(frame, range, [0, 1], { ...CLAMP, easing: EASINGS[animation.easing ?? 'linear'] });
  const shown = direction === 'in' ? t : 1 - t;
  if (kind === 'fade') return { opacity: shown };
  if (kind === 'slide') return { transform: `translateX(${(shown - 1) * 100}%)` };
  return { transform: `scale(${0.8 + 0.2 * shown})`, opacity: shown };
}

function Chart({ layer, frame }) {
  const { width, height, data, chartType } = layer;
  const colors = layer.colors?.length ? layer.colors : ['#4f8cff', '#ffb020', '#39c08f', '#e5577a'];
  const color = (i) => colors[i % colors.length];
  const grow = interpolate(frame, [0, 45], [0, 1], { ...CLAMP, easing: Easing.out(Easing.ease) });
  if (chartType === 'pie') {
    const total = data.reduce((sum, d) => sum + d.value, 0) || 1;
    const r = Math.min(width, height) / 4;
    const length = 2 * Math.PI * r;
    let done = 0;
    return (
      <svg width={width} height={height}>
        <g transform={`translate(${width / 2} ${height / 2}) rotate(-90)`}>
          {data.map((d, i) => {
            const part = (d.value / total) * length * grow;
            const slice = <circle key={i} r={r} fill="none" stroke={color(i)} strokeWidth={r * 2} strokeDasharray={`${part} ${length}`} strokeDashoffset={-done} />;
            done += part;
            return slice;
          })}
        </g>
      </svg>
    );
  }
  // Values below zero hang under the zero line.
  const high = Math.max(0, ...data.map((d) => d.value));
  const low = Math.min(0, ...data.map((d) => d.value));
  const scale = (height - 80) / (high - low || 1);
  const zero = 20 + high * scale;
  const x = (i) => ((i + 0.5) * width) / data.length;
  const y = (v) => zero - v * scale * grow;
  return (
    <svg width={width} height={height}>
      {chartType === 'bar'
        ? data.map((d, i) => <rect key={i} x={x(i) - width / data.length / 3} width={(width / data.length) * 0.66} y={Math.min(zero, y(d.value))} height={Math.abs(zero - y(d.value))} fill={color(i)} />)
        : <polyline fill="none" stroke={color(0)} strokeWidth="8" points={data.map((d, i) => `${x(i)},${y(d.value)}`).join(' ')} />}
      {data.map((d, i) => <text key={`l${i}`} x={x(i)} y={height - 8} fill="#ffffff" fontFamily="sans-serif" fontSize={Math.min(26, width / data.length / 4)} textAnchor="middle">{d.label}</text>)}
    </svg>
  );
}

// A clip shorter than its layer keeps its last image, starts again or disappears.
function Clip({ layer, media, frame }) {
  const trim = layer.trimStartFrame ?? 0;
  const available = media.frames - trim;
  const mode = layer.shortClip ?? 'freeze';
  const over = mode !== 'loop' && frame >= available;
  if (over && mode === 'stop') return null;
  const volume = layer.volume ?? 0;
  const video = (
    <Video src={staticFile(media.file)} trimBefore={trim} loop={mode === 'loop'} muted={over || volume === 0} volume={volume}
      style={{ width: '100%', height: '100%' }} objectFit={layer.objectFit ?? 'cover'} disallowFallbackToOffthreadVideo />
  );
  return over ? <Freeze frame={available - 1}>{video}</Freeze> : video;
}

function Content({ layer, media, frame }) {
  const fill = { width: '100%', height: '100%' };
  switch (layer.type) {
    case 'image':
      return <Img src={staticFile(media[layer.assetId].file)} style={{ ...fill, objectFit: layer.objectFit ?? 'cover' }} />;
    case 'video':
      return <Clip layer={layer} media={media[layer.assetId]} frame={frame} />;
    case 'text':
      return <div style={{ fontFamily: layer.fontFamily ?? 'sans-serif', fontSize: layer.fontSize, color: layer.color, textAlign: layer.align ?? 'left', whiteSpace: 'pre-wrap', lineHeight: 1.2 }}>{layer.content}</div>;
    case 'shape':
      // A line is a thin rectangle: its box gives its length and thickness.
      return <div style={{ ...fill, background: layer.color, borderRadius: layer.shape === 'circle' ? '50%' : (layer.borderRadius ?? 0) }} />;
    default:
      return <Chart layer={layer} frame={frame} />;
  }
}

function Layer({ layer, media }) {
  const frame = useCurrentFrame();
  const animation = animationStyle(layer.animation, frame, layer.endFrame - layer.startFrame);
  return (
    <div style={{ position: 'absolute', left: layer.left, top: layer.top, width: layer.width, height: layer.height, zIndex: layer.zIndex ?? 0, ...animation, opacity: (layer.opacity ?? 1) * (animation.opacity ?? 1) }}>
      <Content layer={layer} media={media} frame={frame} />
    </div>
  );
}

function Scene({ scene, incoming, media }) {
  const frame = useCurrentFrame();
  const style = { backgroundColor: scene.backgroundColor ?? '#000000' };
  if (incoming?.durationFrames) {
    const t = interpolate(frame, [0, incoming.durationFrames], [0, 1], CLAMP);
    if (incoming.type === 'crossfade') style.opacity = t;
    else style.transform = `translateX(${(1 - t) * 100}%)`;
  }
  return (
    <AbsoluteFill style={style}>
      {scene.layers.map((layer, i) => (
        <Sequence key={i} from={layer.startFrame} durationInFrames={layer.endFrame - layer.startFrame} layout="none">
          <Layer layer={layer} media={media} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}

function Track({ track, media }) {
  const { durationFrames: length, fadeInFrames: fadeIn = 0, fadeOutFrames: fadeOut = 0, volume } = track;
  const gain = (f) => volume
    * (fadeIn ? interpolate(f, [0, fadeIn], [0, 1], CLAMP) : 1)
    * (fadeOut ? interpolate(f, [length - fadeOut, length], [1, 0], CLAMP) : 1);
  return <Audio src={staticFile(media[track.assetId].file)} trimBefore={track.trimStartFrame ?? 0} volume={gain} disallowFallbackToHtml5Audio />;
}

export function Declarative({ composition, media }) {
  const { scenes, audioTracks, subtitles } = composition;
  const { width } = useVideoConfig();
  const frame = useCurrentFrame();
  const cue = subtitles?.cues.find((c) => frame >= c.startFrame && frame < c.endFrame);
  let from = 0;
  return (
    <AbsoluteFill style={{ backgroundColor: '#000000' }}>
      {scenes.map((scene, i) => {
        const start = from;
        from += scene.durationFrames - scene.transition.durationFrames;
        return (
          <Sequence key={scene.id} from={start} durationInFrames={scene.durationFrames}>
            <Scene scene={scene} incoming={i > 0 ? scenes[i - 1].transition : undefined} media={media} />
          </Sequence>
        );
      })}
      {audioTracks.map((track, i) => (
        <Sequence key={i} from={track.startFrame} durationInFrames={track.durationFrames} layout="none">
          <Track track={track} media={media} />
        </Sequence>
      ))}
      {cue && (
        <div style={{ position: 'absolute', left: width * 0.1, width: width * 0.8, bottom: 60, textAlign: 'center', fontFamily: 'sans-serif', fontSize: subtitles.fontSize, color: subtitles.color }}>
          <span style={{ background: subtitles.backgroundColor, padding: '4px 16px' }}>{cue.text}</span>
        </div>
      )}
    </AbsoluteFill>
  );
}
