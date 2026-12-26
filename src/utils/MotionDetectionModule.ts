import { NativeModules } from 'react-native';

interface IMotionDetectionModule {
  /** Resolves true when the frame should trigger: motion, and with requireFace a face too. */
  compareImages(imagePath: string, threshold: number, requireFace: boolean): Promise<boolean>;
  /** The same for a single frame the module takes itself. Rejects when the camera is not available. */
  compareFrame(cameraPosition: string, threshold: number, requireFace: boolean): Promise<boolean>;
  /** Lets go of the camera of compareFrame; the next call opens it again. */
  releaseCamera(): Promise<boolean>;
  reset(): Promise<boolean>;
}

const { MotionDetectionModule } = NativeModules;

if (!MotionDetectionModule) {
  console.error('[MotionDetectionModule] Native module not found. Did you rebuild the app?');
}

export default MotionDetectionModule as IMotionDetectionModule;
