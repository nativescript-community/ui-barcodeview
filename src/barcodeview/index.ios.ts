import { request } from '@nativescript-community/perms';
import { Color } from '@nativescript/core/color';
import { ImageSource } from '@nativescript/core/image-source';
import {
    BarcodeFormat,
    BarcodeView as BarcodeScannerBaseView,
    formatsProperty,
    pauseProperty,
    preferFrontCameraProperty,
    torchOnProperty,
} from './index.common';

/**
 * Target of the tap gesture recognizer. UIKit keeps the target unretained, so the view holds this object
 * and this object only holds a weak reference to the view: no retain cycle.
 */
@NativeClass
class BarcodeTapHandler extends NSObject {
    public static ObjCExposedMethods = {
        onTap: { returns: interop.types.void, params: [interop.types.id] },
    };
    private _owner: WeakRef<BarcodeView>;

    static initWithOwner(owner: WeakRef<BarcodeView>): BarcodeTapHandler {
        const handler = BarcodeTapHandler.new() as BarcodeTapHandler;
        handler._owner = owner;
        return handler;
    }

    onTap(recognizer: UITapGestureRecognizer) {
        // `get` is the old NativeScript WeakRef accessor, `deref` the standard one
        const ref = this._owner as any;
        const owner = ref && (ref.deref ? ref.deref() : ref.get()) as BarcodeView;
        if (owner && recognizer && recognizer.view) {
            owner.focusAt(recognizer.locationInView(recognizer.view));
        }
    }
}

export class BarcodeView extends BarcodeScannerBaseView {
    private _reader: QRCodeReader;
    private _hasSupport;
    private _tapHandler: BarcodeTapHandler;
    private _tapRecognizer: UITapGestureRecognizer;

    constructor() {
        super();
        this._hasSupport = AVCaptureDevice.defaultDeviceWithMediaType(AVMediaTypeVideo) !== null;
        if (this._hasSupport) {
            if (typeof AVAudioSession.sharedInstance().setCategoryModeOptionsError === 'function') {
                // if music was playing, it would stop unless we do this:
                AVAudioSession.sharedInstance().setCategoryModeOptionsError(
                    AVAudioSessionCategoryPlayback,
                    AVAudioSessionModeDefault,
                    AVAudioSessionCategoryOptions.MixWithOthers,
                );
            }
        }
    }
    createNativeView() {
        const v = super.createNativeView() as UIView;
        const types = getBarcodeTypes(this.formats);
        this._reader = QRCodeReader.readerWithMetadataObjectTypes(types as any);
        if (this._hasSupport) {
            v.layer.insertSublayerAtIndex(this._reader.previewLayer, 0);
        }
        return v;
    }

    disposeNativeView() {
        if (this._tapRecognizer) {
            const view = this._tapRecognizer.view;
            if (view) {
                view.removeGestureRecognizer(this._tapRecognizer);
            }
            this._tapRecognizer = null;
        }
        this._tapHandler = null;
        this._reader = null;
        this._player = null;
        this.lastText = null;
        // this._scanner.delegate = null;
        // this._scanner = null;
    }
    private _player: AVAudioPlayer;
    private lastText: string;

    initNativeView() {
        super.initNativeView();
        if (this._hasSupport && this.nativeViewProtected) {
            // tap to focus. The recognizer does not cancel touches, so nothing else on the view is affected.
            this._tapHandler = BarcodeTapHandler.initWithOwner(new WeakRef(this));
            this._tapRecognizer = UITapGestureRecognizer.alloc().initWithTargetAction(this._tapHandler, 'onTap');
            this._tapRecognizer.cancelsTouchesInView = false;
            this.nativeViewProtected.addGestureRecognizer(this._tapRecognizer);
        }
        this._reader.setCompletionWithBlock((text, format) => {
            if (!this.reportDuplicates && text === this.lastText) {
                // Prevent duplicate scans
                return;
            }
            this.lastText = text;
            if (this.beepOnScan) {
                if (!this._player) {
                    const beepPath = NSBundle.mainBundle.pathForResourceOfType('beep', 'caf');
                    if (beepPath) {
                        this._player = AVAudioPlayer.alloc().initWithContentsOfURLError(NSURL.fileURLWithPath(beepPath));
                        this._player.numberOfLoops = 1;
                        this._player.volume = 0.7; // this is not the actual volume, as that really depends on the device volume
                        this._player.prepareToPlay();
                    }
                }
                this._player && this._player.play();
            }

            let barcodeFormat = getBarcodeFormat(format);
            if (shouldReturnEAN13AsUPCA(barcodeFormat, text, this.formats)) {
                barcodeFormat = 'UPC_A';
                text = text.substring(1);
            }
            this.notify({
                eventName: BarcodeScannerBaseView.scanResultEvent,
                object: this,
                format: getBarcodeFormat(format),
                text,
            });
        });
        if (!this.pause) {
            this.resumeScanning();
        }
    }
    public onLayout(left: number, top: number, right: number, bottom: number): void {
        super.onLayout(left, top, right, bottom);
        if (this._hasSupport && this.nativeViewProtected && this._reader) {
            this._reader.previewLayer.frame = this.nativeViewProtected.layer.bounds;
        }
    }

    pauseScanning(): void {
        if (this._reader && this._reader.running()) {
            this._reader.stopScanning();
        }
    }

    resumeScanning(): void {
        if (this._reader && !this._reader.running()) {
            request('camera')
                .then((r) => (Array.isArray(r) ? r[0] : r) === 'authorized')
                .then((r) => {
                    if (r && this._reader) {
                        this._reader.startScanning();
                        this.configureFocus();
                    }
                })
                .catch((err) => {
                    console.error(err);
                    setTimeout(() => {
                        throw err;
                    }, 0);
                });
        }
    }

    /** The device of the input the capture session currently uses (the QRCodeReader swaps inputs to switch camera). */
    private getCaptureDevice(): AVCaptureDevice | null {
        const previewLayer = this._reader && this._reader.previewLayer;
        const session = previewLayer && previewLayer.session;
        const input = session && (session.inputs.firstObject as AVCaptureDeviceInput);
        return (input && input.device) || null;
    }

    /**
     * Continuous autofocus and autoexposure: the default is a one-shot focus, so a code held close can stay blurred.
     * Called each time the camera starts or switches, as the device in use can change.
     */
    private configureFocus() {
        const device = this.getCaptureDevice();
        if (!device) {
            return;
        }
        let locked = false;
        try {
            locked = device.lockForConfiguration();
            if (!locked) {
                return;
            }
            if (device.isFocusModeSupported(AVCaptureFocusMode.ContinuousAutoFocus)) {
                device.focusMode = AVCaptureFocusMode.ContinuousAutoFocus;
            }
            if (device.isExposureModeSupported(AVCaptureExposureMode.ContinuousAutoExposure)) {
                device.exposureMode = AVCaptureExposureMode.ContinuousAutoExposure;
            }
            // a choice: codes are scanned close up, so do not hunt for far objects
            if (device.autoFocusRangeRestrictionSupported) {
                device.autoFocusRangeRestriction = AVCaptureAutoFocusRangeRestriction.Near;
            }
            // faster focus changes matter more than smooth ones for scanning
            if (device.smoothAutoFocusSupported) {
                device.smoothAutoFocusEnabled = false;
            }
        } catch (error) {
            // focusing is a convenience: a device that refuses keeps its current mode
        } finally {
            if (locked) {
                device.unlockForConfiguration();
            }
        }
    }

    /** Tap to focus. `point` is in the coordinate space of the native view. */
    focusAt(point: CGPoint) {
        const view = this.nativeViewProtected as UIView;
        const device = this.getCaptureDevice();
        if (!view || !device || !this._reader || !this._reader.running()) {
            return;
        }
        const previewLayer = this._reader.previewLayer;
        let locked = false;
        try {
            const layerPoint = view.layer.convertPointToLayer(point, previewLayer);
            const devicePoint = previewLayer.captureDevicePointOfInterestForPoint(layerPoint);
            locked = device.lockForConfiguration();
            if (!locked) {
                return;
            }
            if (device.focusPointOfInterestSupported) {
                device.focusPointOfInterest = devicePoint;
                // continuous autofocus keeps refocusing from this point
                if (device.isFocusModeSupported(AVCaptureFocusMode.ContinuousAutoFocus)) {
                    device.focusMode = AVCaptureFocusMode.ContinuousAutoFocus;
                } else if (device.isFocusModeSupported(AVCaptureFocusMode.AutoFocus)) {
                    device.focusMode = AVCaptureFocusMode.AutoFocus;
                }
            }
            if (device.exposurePointOfInterestSupported) {
                device.exposurePointOfInterest = devicePoint;
                if (device.isExposureModeSupported(AVCaptureExposureMode.ContinuousAutoExposure)) {
                    device.exposureMode = AVCaptureExposureMode.ContinuousAutoExposure;
                } else if (device.isExposureModeSupported(AVCaptureExposureMode.AutoExpose)) {
                    device.exposureMode = AVCaptureExposureMode.AutoExpose;
                }
            }
        } catch (error) {
            // focusing is a convenience: a device that refuses keeps its current mode
        } finally {
            if (locked) {
                device.unlockForConfiguration();
            }
        }
    }

    triggerScan(view) {
        // this.nativeViewProtected.decodeSingle(this.callback);
    }

    [pauseProperty.setNative](value: boolean) {
        if (value) {
            this.pauseScanning();
        } else {
            this.resumeScanning();
        }
    }
    [torchOnProperty.setNative](value: boolean) {
        this._reader.setTorch(value);
    }

    [formatsProperty.setNative](value: string) {
        const types = getBarcodeTypes(value);
        this._reader.setMetadataObjectTypes(types);
    }

    [preferFrontCameraProperty.setNative](value: boolean) {
        this._reader.switchDeviceInput();
        if (this._reader.running()) {
            // the capture device changed
            this.configureFocus();
        }
    }
}

const shouldReturnEAN13AsUPCA = (barcodeFormat: BarcodeFormat, value: string, requestedFormats?: string): boolean =>
    barcodeFormat === 'EAN_13' && value.indexOf('0') === 0;
// why not add the line below? Well, see https://github.com/EddyVerbruggen/nativescript-barcodeview/issues/176
// && (!requestedFormats || requestedFormats.indexOf("UPC_A") > -1);
function nativeFormat(format: BarcodeFormat) {
    switch (format) {
        case 'QR_CODE':
            return AVMetadataObjectTypeQRCode;
        case 'PDF_417':
            return AVMetadataObjectTypePDF417Code;
        case 'AZTEC':
            return AVMetadataObjectTypeAztecCode;
        case 'UPC_E':
            return AVMetadataObjectTypeUPCECode;
        case 'CODE_39':
            return AVMetadataObjectTypeCode39Code;
        case 'CODE_39_MOD_43':
            return AVMetadataObjectTypeCode39Mod43Code;
        case 'CODE_93':
            return AVMetadataObjectTypeCode93Code;
        case 'CODE_128':
            return AVMetadataObjectTypeCode128Code;
        case 'DATA_MATRIX':
            return AVMetadataObjectTypeDataMatrixCode;
        case 'EAN_8':
            return AVMetadataObjectTypeEAN8Code;
        case 'ITF':
            return AVMetadataObjectTypeITF14Code;
        case 'INTERLEAVED_2_OF_5':
            return AVMetadataObjectTypeInterleaved2of5Code;
        // see https://github.com/EddyVerbruggen/nativescript-barcodeview/issues/176
        case 'EAN_13':
        case 'UPC_A':
            return AVMetadataObjectTypePDF417Code;
    }
    return null;
}

const getBarcodeFormat = (nativeFormat: string): BarcodeFormat => {
    if (nativeFormat === AVMetadataObjectTypeQRCode) return 'QR_CODE';
    else if (nativeFormat === AVMetadataObjectTypePDF417Code) return 'PDF_417';
    else if (nativeFormat === AVMetadataObjectTypeAztecCode) return 'AZTEC';
    else if (nativeFormat === AVMetadataObjectTypeUPCECode) return 'UPC_E';
    else if (nativeFormat === AVMetadataObjectTypeCode39Code) return 'CODE_39';
    else if (nativeFormat === AVMetadataObjectTypeCode39Mod43Code) return 'CODE_39_MOD_43';
    else if (nativeFormat === AVMetadataObjectTypeCode93Code) return 'CODE_93';
    else if (nativeFormat === AVMetadataObjectTypeCode128Code) return 'CODE_128';
    else if (nativeFormat === AVMetadataObjectTypeDataMatrixCode) return 'DATA_MATRIX';
    else if (nativeFormat === AVMetadataObjectTypeEAN8Code) return 'EAN_8';
    else if (nativeFormat === AVMetadataObjectTypeITF14Code) return 'ITF';
    else if (nativeFormat === AVMetadataObjectTypeEAN13Code) return 'EAN_13';
    else if (nativeFormat === AVMetadataObjectTypeInterleaved2of5Code) return 'INTERLEAVED_2_OF_5';
    else {
        console.log(
            'Unknown format scanned: ' +
                nativeFormat +
                ', please report this at https://github.com/EddyVerbruggen/nativescript-barcodeview/issues',
        );
        return nativeFormat as BarcodeFormat;
    }
};

const getBarcodeTypes = (formatsString: string): string[] => {
    const types = [];
    if (formatsString) {
        const formats = formatsString.split(',');
        for (let format of formats) {
            format = format.trim();
            const nFormat = nativeFormat(format as BarcodeFormat);
            if (nFormat) {
                types.push(nFormat);
            }
        }
    } else {
        types.push(
            AVMetadataObjectTypeUPCECode,
            AVMetadataObjectTypeCode39Code,
            AVMetadataObjectTypeCode39Mod43Code,
            AVMetadataObjectTypeEAN13Code,
            AVMetadataObjectTypeEAN8Code,
            AVMetadataObjectTypeCode93Code,
            AVMetadataObjectTypeCode128Code,
            AVMetadataObjectTypeDataMatrixCode,
            AVMetadataObjectTypeITF14Code,
            AVMetadataObjectTypePDF417Code,
            AVMetadataObjectTypeQRCode,
            AVMetadataObjectTypeAztecCode,
            AVMetadataObjectTypeInterleaved2of5Code,
        );
    }
    return types;
};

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
    const data = NSString.stringWithString(text).dataUsingEncoding(NSISOLatin1StringEncoding);
    let generatorKey;
    switch (type) {
        case 'QR_CODE':
            generatorKey = 'CIQRCodeGenerator';
            break;
        case 'PDF_417':
            generatorKey = 'CIPDF417BarcodeGenerator';
            break;
        case 'AZTEC':
            generatorKey = 'CIAztecCodeGenerator';
            break;
        case 'UPC_E':
        case 'CODE_39':
        case 'CODE_39_MOD_43':
        case 'CODE_93':
        case 'EAN_13':
        case 'EAN_8':
        case 'UPC_A':
        case 'CODE_128':
            generatorKey = 'CICode128BarcodeGenerator';
            break;
    }
    if (generatorKey) {
        const filter = CIFilter.filterWithName(generatorKey);
        if (filter) {
            filter.setValueForKey(data, 'inputMessage');
            // filter.setValueForKey('H', 'inputCorrectionLevel');

            let output = filter.outputImage;
            if (output) {
                if (frontColor || backColor) {
                    //change qrcode color : #1e3259
                    const filterFalseColor = CIFilter.filterWithName('CIFalseColor');
                    filterFalseColor.setDefaults();
                    filterFalseColor.setValueForKey(output, 'inputImage');
                    // convert method
                    if (frontColor) {
                        const color = frontColor instanceof Color ? frontColor : new Color(frontColor);
                        filterFalseColor.setValueForKey(CIColor.colorWithCGColor(color.ios.CGColor), 'inputColor0');
                    } else {
                        filterFalseColor.setValueForKey(CIColor.colorWithString('black'), 'inputColor0');
                    }
                    if (backColor) {
                        const color = backColor instanceof Color ? backColor : new Color(backColor);
                        filterFalseColor.setValueForKey(CIColor.colorWithCGColor(color.ios.CGColor), 'inputColor1');
                    } else {
                        filterFalseColor.setValueForKey(CIColor.colorWithString('white'), 'inputColor1');
                    }
                    output = filterFalseColor.outputImage;
                }
                const scaleX = width / output.extent.size.width;
                const scaleY = height / output.extent.size.height;

                output = output.imageByApplyingTransform(CGAffineTransformMakeScale(scaleX, scaleY));

                const context = CIContext.context();
                if (context) {
                    // if we create the UIImage directly from the CIImage then it wont be drawn correctly in UIImageView
                    // the contentMode won't be respected, and it won't even draw with SDAnimatedImageView
                    const CGImage = context.createCGImageFromRect(output, output.extent);
                    return new ImageSource(
                        UIImage.imageWithCGImageScaleOrientation(CGImage, UIScreen.mainScreen.scale, UIImageOrientation.Up),
                    );
                }
            }
        }
    }
    return null;
}
