import { RecordingStatus, StatusEmitter } from './status.js';

export async function requestMicrophoneAccess() {
  // 에코 제거/노이즈 억제/자동 볼륨조절은 통화용 기능이라 가상 오디오 케이블 같은 입력에서는
  // 오히려 소리를 무음으로 걸러버릴 수 있어서 꺼둔다.
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
}

export class Recorder {
  constructor(stream, onChunk) {
    this.status = new StatusEmitter();
    this.mediaRecorder = new MediaRecorder(stream);

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        onChunk(event.data);
      }
    };

    this.mediaRecorder.onstart = () => {
      this.status.set(RecordingStatus.RECORDING);
    };

    this.mediaRecorder.onstop = () => {
      this.status.set(RecordingStatus.STOPPED);
    };

    this.mediaRecorder.onerror = () => {
      this.status.set(RecordingStatus.ERROR);
    };
  }

  start() {
    this.mediaRecorder.start(1000);
  }

  stop() {
    this.mediaRecorder.stop();
  }
}
