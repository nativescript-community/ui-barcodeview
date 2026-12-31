import { request } from '@nativescript-community/perms';
import { AndroidActivityEventData, Application } from '@nativescript/core/application';
import { Color } from '@nativescript/core/color';
import { ImageSource } from '@nativescript/core/image-source';
import {
    BarcodeFormat,
    BarcodeView as BarcodeScannerBaseView,
    beepOnScanProperty,
    formatsProperty,
    pauseProperty,
    preferFrontCameraProperty,
    torchOnProperty,
} from './index.common';

function nativeFormat(format: BarcodeFormat) {
    const NBarcodeFormat = com.google.zxing.BarcodeFormat;
    switch (format) {
        case 'QR_CODE':
            return NBarcodeFormat.QR_CODE;
        case 'PDF_417':
            return NBarcodeFormat.PDF_417;
        case 'AZTEC':
            return NBarcodeFormat.AZTEC;
        case 'UPC_E':
            return NBarcodeFormat.UPC_E;
        case 'CODE_39':
            return NBarcodeFormat.CODE_39;
        case 'CODE_93':
            return NBarcodeFormat.CODE_93;
        case 'CODE_128':
            return NBarcodeFormat.CODE_128;
        case 'DATA_MATRIX':
            return NBarcodeFormat.DATA_MATRIX;
        case 'EAN_8':
            return NBarcodeFormat.EAN_8;
        case 'ITF':
            return NBarcodeFormat.ITF;
        // see https://github.com/EddyVerbruggen/nativescript-barcodeview/issues/176
        case 'EAN_13':
        case 'UPC_A':
            return NBarcodeFormat.PDF_417;
    }
    return null;
}

const getBarcodeTypes = (formatsString: string): java.util.ArrayList<com.google.zxing.BarcodeFormat> => {
    const types = new java.util.ArrayList<com.google.zxing.BarcodeFormat>();
    const BarcodeFormat = com.google.zxing.BarcodeFormat;
    if (formatsString) {
        const formats = formatsString.split(',');
        for (let format of formats) {
            format = format.trim();
            const nFormat = nativeFormat(format as BarcodeFormat);
            if (nFormat) {
                types.add(nFormat);
            }
        }
    } else {
        types.add(BarcodeFormat.UPC_E);
        types.add(BarcodeFormat.CODE_39);
        types.add(BarcodeFormat.EAN_8);
        types.add(BarcodeFormat.EAN_13);
        types.add(BarcodeFormat.CODE_93);
        types.add(BarcodeFormat.CODE_128);
        types.add(BarcodeFormat.DATA_MATRIX);
        types.add(BarcodeFormat.ITF);
        types.add(BarcodeFormat.PDF_417);
        types.add(BarcodeFormat.QR_CODE);
        types.add(BarcodeFormat.AZTEC);
    }
    return types;
};

export class BarcodeView extends BarcodeScannerBaseView {
    nativeViewProtected: com.journeyapps.barcodescanner.BarcodeView;
    static beepManager: com.google.zxing.client.android.BeepManager;

    callback: com.journeyapps.barcodescanner.BarcodeCallback;
    private lastText: string;

    createNativeView() {
        return new com.journeyapps.barcodescanner.BarcodeView(this._context);
    }

    onActivityResume(event: AndroidActivityEventData) {
        this.nativeViewProtected.resume();
    }

    onActivityPause(event: AndroidActivityEventData) {
        this.nativeViewProtected.pause();
    }
    initNativeView() {
        super.initNativeView();
        const barcodeView = this.nativeViewProtected;

        this.callback = new com.journeyapps.barcodescanner.BarcodeCallback({
            barcodeResult: (result: com.journeyapps.barcodescanner.BarcodeResult) => {
                const text = result.getText();
                if (!text) {
                    return;
                }
                // console.log('barcodeResult', text, this.reportDuplicates, this.lastText)
                if (!this.reportDuplicates && text === this.lastText) {
                    // Prevent duplicate scans
                    return;
                }
                this.lastText = text;
                if (BarcodeView.beepManager && this.beepOnScan) {
                    BarcodeView.beepManager.playBeepSound();
                }
                this.notify({
                    eventName: BarcodeScannerBaseView.scanResultEvent,
                    object: this,
                    format: result.getBarcodeFormat().toString(),
                    text: result.getText(),
                });
            },
            possibleResultPoints(param0: java.util.List<com.google.zxing.ResultPoint>) {},
        });
        barcodeView.decodeContinuous(this.callback);
        //@ts-ignore
        Application.android.on('onActivityResumed', this.onActivityResume, this);
        //@ts-ignore
        Application.android.on('onActivityPaused', this.onActivityPause, this);
        if (!this.formats) {
            const types = getBarcodeTypes(null);
            barcodeView.setDecoderFactory(new com.journeyapps.barcodescanner.DefaultDecoderFactory(types));
        }
        // one-shot focus is what the library starts with: a code held close stays blurred. Continuous focus, and a tap steers it.
        const cameraSettings = barcodeView.getCameraSettings();
        cameraSettings.setAutoFocusEnabled(true);
        cameraSettings.setContinuousFocusEnabled(true);
        barcodeView.setCameraSettings(cameraSettings);
        barcodeView.setOnTouchListener(
            new android.view.View.OnTouchListener({
                onTouch: (_view, event) => {
                    if (event.getAction() === android.view.MotionEvent.ACTION_UP) {
                        this.focusAt(event.getX(), event.getY());
                    }
                    return true;
                },
            })
        );
        if (!this.pause) {
            this.resumeScanning();
        }
    }

    /** Tap to focus: a focus and metering area of the camera (coordinates -1000..1000, rotated like the preview) around the touch point. */
    focusAt(x: number, y: number) {
        try {
            const barcodeView = this.nativeViewProtected;
            const width = barcodeView.getWidth();
            const height = barcodeView.getHeight();
            const instance = barcodeView.getCameraInstance();
            if (!width || !height || !instance) {
                return;
            }
            const cameraId = barcodeView.getCameraSettings().getRequestedCameraId();
            const info = new android.hardware.Camera.CameraInfo();
            android.hardware.Camera.getCameraInfo(cameraId, info);
            const activity = Application.android.foregroundActivity || Application.android.startActivity;
            const degrees = activity.getWindowManager().getDefaultDisplay().getRotation() * 90;
            const front = info.facing === android.hardware.Camera.CameraInfo.CAMERA_FACING_FRONT;
            const orientation = front ? (360 - ((info.orientation + degrees) % 360)) % 360 : (info.orientation - degrees + 360) % 360;
            const matrix = new android.graphics.Matrix();
            matrix.setScale(front ? -1 : 1, 1);
            matrix.postRotate(orientation);
            matrix.postScale(width / 2000, height / 2000);
            matrix.postTranslate(width / 2, height / 2);
            const inverse = new android.graphics.Matrix();
            matrix.invert(inverse);
            const point = Array.create('float', 2);
            point[0] = x;
            point[1] = y;
            inverse.mapPoints(point);
            const half = 150;
            const clamp = (value: number) => Math.max(-1000, Math.min(1000, Math.round(value)));
            const centerX = Math.max(-1000 + half, Math.min(1000 - half, point[0]));
            const centerY = Math.max(-1000 + half, Math.min(1000 - half, point[1]));
            const area = new android.hardware.Camera.Area(new android.graphics.Rect(clamp(centerX - half), clamp(centerY - half), clamp(centerX + half), clamp(centerY + half)), 1000);
            const areas = new java.util.ArrayList<android.hardware.Camera.Area>();
            areas.add(area);
            instance.changeCameraParameters(
                new com.journeyapps.barcodescanner.camera.CameraParametersCallback({
                    changeCameraParameters: (parameters) => {
                        if (parameters.getMaxNumFocusAreas() > 0) {
                            parameters.setFocusAreas(areas);
                        }
                        if (parameters.getMaxNumMeteringAreas() > 0) {
                            parameters.setMeteringAreas(areas);
                        }
                        return parameters;
                    },
                })
            );
        } catch (error) {
            // focusing is a convenience: a camera that refuses keeps its continuous focus
        }
    }

    disposeNativeView() {
        const barcodeView = this.nativeViewProtected;
        barcodeView.decodeContinuous(null);
        barcodeView.stopDecoding();
        barcodeView.pause();
        this.callback = null;
        // this.beepManager = null;

        Application.android.off('onActivityResumed', this.onActivityResume, this);
        Application.android.off('onActivityPaused', this.onActivityPause, this);
        super.disposeNativeView();
    }

    pauseScanning(): void {
        this.nativeViewProtected.pause();
    }

    resumeScanning(): void {
        request('camera')
            .then((r) => (Array.isArray(r) ? r[0] : r) === 'authorized')
            .then((r) => {
                if (r) {
                    this.nativeViewProtected.resume();
                }
            });
    }
    triggerScan(view) {
        this.nativeViewProtected.decodeSingle(this.callback);
    }

    [formatsProperty.setNative](value: string) {
        this.formats = value;

        const types = getBarcodeTypes(value);
        this.nativeViewProtected.setDecoderFactory(new com.journeyapps.barcodescanner.DefaultDecoderFactory(types));
    }

    [torchOnProperty.setNative](value: boolean) {
        this.nativeViewProtected.setTorch(value);
    }

    [preferFrontCameraProperty.setNative](value: boolean) {
        this.preferFrontCamera = value;

        const barcodeView = this.nativeViewProtected;
        const settings = barcodeView.getCameraSettings();

        if (barcodeView.isPreviewActive()) {
            barcodeView.pause();
        }

        //swap the id of the camera to be used
        if (value && settings.getRequestedCameraId() === android.hardware.Camera.CameraInfo.CAMERA_FACING_BACK) {
            settings.setRequestedCameraId(android.hardware.Camera.CameraInfo.CAMERA_FACING_FRONT);
        } else if (!value && settings.getRequestedCameraId() === android.hardware.Camera.CameraInfo.CAMERA_FACING_FRONT) {
            settings.setRequestedCameraId(android.hardware.Camera.CameraInfo.CAMERA_FACING_BACK);
        }
        barcodeView.setCameraSettings(settings);

        barcodeView.resume();
    }

    [beepOnScanProperty.setNative](value: boolean) {
        if (value && !BarcodeView.beepManager) {
            BarcodeView.beepManager = new com.google.zxing.client.android.BeepManager(this._context);
        }
    }

    [pauseProperty.setNative](value: boolean) {
        if (value) {
            this.pauseScanning();
        } else {
            this.resumeScanning();
        }
    }
}

export function generateBarCode({
    text,
    type,
    width,
    height,
    frontColor,
    backColor,
}: {
    text: string;
    type: BarcodeFormat;
    width: number;
    height: number;
    frontColor?: Color | string;
    backColor?: Color | string;
}) {
    const barcodeEncoder = new com.nativescript.barcodeview.BarcodeEncoder();
    if (frontColor) {
        const color = frontColor instanceof Color ? frontColor : new Color(frontColor);
        barcodeEncoder.frontColor = color.android;
    }
    if (backColor) {
        const color = backColor instanceof Color ? backColor : new Color(backColor);
        barcodeEncoder.backColor = color.android;
    }
    const nFormat = nativeFormat(type);
    if (nFormat) {
        const bitmap = barcodeEncoder.encodeBitmap(text, nFormat, width, height);
        return new ImageSource(bitmap);
    }
    return null;
}
