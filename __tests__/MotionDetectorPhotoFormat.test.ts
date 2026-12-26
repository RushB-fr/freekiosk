/** Motion detection takes the photo size closest to 640x480 and runs the camera at 10 fps. */
jest.mock('react-native-vision-camera', () => ({}));

const { pickPhotoFormat, pickFps } = require('../src/components/MotionDetector');

const format = (photoWidth: number, photoHeight: number) => ({ photoWidth, photoHeight });

describe('pickPhotoFormat', () => {
  it('picks the size closest to 640x480', () => {
    const formats = [format(1600, 1200), format(1280, 960), format(640, 480), format(176, 144)];
    expect(pickPhotoFormat(formats)).toBe(formats[2]);
  });

  it('leaves the camera default when the device lists no formats', () => {
    expect(pickPhotoFormat([])).toBeUndefined();
    expect(pickPhotoFormat(undefined)).toBeUndefined();
  });
});

describe('pickFps', () => {
  it('is 10, clamped to the range of the format', () => {
    expect(pickFps({ minFps: 5, maxFps: 30 })).toBe(10);
    expect(pickFps({ minFps: 15, maxFps: 30 })).toBe(15);
    expect(pickFps({ minFps: 1, maxFps: 8 })).toBe(8);
    expect(pickFps(undefined)).toBeUndefined();
  });
});
