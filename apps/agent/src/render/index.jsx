import { Composition, registerRoot } from 'remotion';
import { Declarative, durationOf } from './Declarative.jsx';

const Root = () => (
  <Composition
    id="declarative"
    component={Declarative}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={1}
    calculateMetadata={({ props }) => ({
      width: props.composition.width,
      height: props.composition.height,
      fps: props.composition.fps,
      durationInFrames: durationOf(props.composition),
    })}
    defaultProps={{ composition: { width: 64, height: 64, fps: 30, scenes: [], audioTracks: [] }, media: {} }}
  />
);

registerRoot(Root);
