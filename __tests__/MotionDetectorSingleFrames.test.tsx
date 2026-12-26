/**
 * On a camera with full hardware support the native module takes one frame per second itself:
 * no Camera view, a pause after a failure (another app has the camera, #301), and the camera is
 * released in the background and when detection stops.
 */
export {};

const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;
const { AppState, NativeModules } = require('react-native');

const compareFrame = jest.fn();
const releaseCamera = jest.fn(() => Promise.resolve(true));
NativeModules.MotionDetectionModule = {
  compareFrame,
  releaseCamera,
  compareImages: jest.fn(),
  reset: jest.fn(() => Promise.resolve(true)),
};

const mockCameraView = jest.fn(() => null);
jest.mock('react-native-vision-camera', () => {
  const device = { hardwareLevel: 'full', formats: [] };
  return {
    Camera: () => mockCameraView(),
    useCameraDevice: () => device,
    useCameraPermission: () => ({ hasPermission: true }),
  };
});

const MotionDetector = require('../src/components/MotionDetector').default;

const onMotionDetected = jest.fn();
let onAppState: (state: string) => void = () => {};
let renderer: any;

const element = (enabled: boolean) =>
  React.createElement(MotionDetector, { enabled, onMotionDetected, sensitivity: 'medium', requireFace: true });

// In 100 ms steps so the promises of a capture settle before the next tick
const advance = async (ms: number) => {
  for (let t = 0; t < ms; t += 100) {
    await act(async () => { jest.advanceTimersByTime(100); });
  }
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  compareFrame.mockReset();
  compareFrame.mockImplementation(() => Promise.resolve(false));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  (AppState as any).currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, handler: any) => {
    onAppState = handler;
    return { remove: jest.fn() };
  }) as any);
  act(() => { renderer = TestRenderer.create(element(true)); });
});

afterEach(() => {
  act(() => { renderer.unmount(); });
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('MotionDetector with single frames', () => {
  it('takes one frame per second, the face check only after the warm-up', async () => {
    await advance(5100);
    expect(compareFrame).toHaveBeenCalledTimes(5);
    expect(compareFrame.mock.calls.map((c: any[]) => c[2])).toEqual([false, false, false, true, true]);
    expect(mockCameraView).not.toHaveBeenCalled();
  });

  it('reports motion after the warm-up only', async () => {
    compareFrame.mockImplementation(() => Promise.resolve(true));
    await advance(3100);
    expect(onMotionDetected).not.toHaveBeenCalled();
    await advance(1000);
    expect(onMotionDetected).toHaveBeenCalledTimes(1);
  });

  it('waits longer after each failure, and warms up again', async () => {
    compareFrame.mockImplementation(() => Promise.reject(new Error('Could not open the front camera')));
    await advance(1100);
    expect(compareFrame).toHaveBeenCalledTimes(1);
    await advance(1500); // 2 s pause
    expect(compareFrame).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(compareFrame).toHaveBeenCalledTimes(2);
    compareFrame.mockClear();
    await advance(4000); // 5 s pause
    expect(compareFrame).not.toHaveBeenCalled();
    compareFrame.mockImplementation(() => Promise.resolve(true));
    await advance(2500); // three warm-up frames
    expect(compareFrame).toHaveBeenCalledTimes(3);
    expect(onMotionDetected).not.toHaveBeenCalled();
    await advance(1000);
    expect(onMotionDetected).toHaveBeenCalledTimes(1);
  });

  it('releases the camera in the background and takes no frames there', async () => {
    await advance(1100);
    releaseCamera.mockClear();
    compareFrame.mockClear();
    (AppState as any).currentState = 'background';
    act(() => onAppState('background'));
    expect(releaseCamera).toHaveBeenCalledTimes(1);
    await advance(3000);
    expect(compareFrame).not.toHaveBeenCalled();
    (AppState as any).currentState = 'active';
    act(() => onAppState('active'));
    await advance(1100);
    expect(compareFrame).toHaveBeenCalled();
  });

  it('releases the camera when detection is turned off', async () => {
    await advance(1100);
    releaseCamera.mockClear();
    compareFrame.mockClear();
    act(() => { renderer.update(element(false)); });
    expect(releaseCamera).toHaveBeenCalled();
    await advance(3000);
    expect(compareFrame).not.toHaveBeenCalled();
  });
});
