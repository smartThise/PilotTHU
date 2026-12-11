// Apple speech recognition adapted from the open-source OneTHU capsule.
#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#import <TargetConditionals.h>

static NSMutableString *g_text = nil;
static SFSpeechRecognizer *g_rec = nil;
static AVAudioEngine *g_engine = nil;
static SFSpeechAudioBufferRecognitionRequest *g_req = nil;

void pilotthu_speech_stop(void);

int pilotthu_speech_supported(void) {
    if (@available(macOS 10.15, *)) {
        return SFSpeechRecognizer.authorizationStatus != SFSpeechRecognizerAuthorizationStatusRestricted ? 1 : 0;
    }
    return 0;
}

// 1 already granted, 2 newly granted, 3 awaiting a decision, 0 speech denied, -1 microphone denied.
int pilotthu_speech_authorize(void) {
    AVAuthorizationStatus microphone = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    SFSpeechRecognizerAuthorizationStatus speech = SFSpeechRecognizer.authorizationStatus;
    if (microphone == AVAuthorizationStatusDenied || microphone == AVAuthorizationStatusRestricted) return -1;
    if (speech == SFSpeechRecognizerAuthorizationStatusDenied || speech == SFSpeechRecognizerAuthorizationStatusRestricted) return 0;
    BOOL prompted = microphone == AVAuthorizationStatusNotDetermined || speech == SFSpeechRecognizerAuthorizationStatusNotDetermined;
    if (microphone == AVAuthorizationStatusNotDetermined) {
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        dispatch_async(dispatch_get_main_queue(), ^{
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                (void)granted;
                dispatch_semaphore_signal(done);
            }];
        });
        dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_SEC));
        microphone = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    }
    if (microphone != AVAuthorizationStatusAuthorized) return microphone == AVAuthorizationStatusNotDetermined ? 3 : -1;
    if (speech == SFSpeechRecognizerAuthorizationStatusNotDetermined) {
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        dispatch_async(dispatch_get_main_queue(), ^{
            [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
                (void)status;
                dispatch_semaphore_signal(done);
            }];
        });
        dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_SEC));
        speech = SFSpeechRecognizer.authorizationStatus;
    }
    if (speech != SFSpeechRecognizerAuthorizationStatusAuthorized) return speech == SFSpeechRecognizerAuthorizationStatusNotDetermined ? 3 : 0;
    return prompted ? 2 : 1;
}

/** 开始一次识别会话（重复调用先停旧的）。返回：1 成功 0 无权限 -1 引擎/模型失败 */
int pilotthu_speech_start(const char *language) {
    if (@available(macOS 10.15, *)) {
        pilotthu_speech_stop();
        if (SFSpeechRecognizer.authorizationStatus != SFSpeechRecognizerAuthorizationStatusAuthorized ||
            [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] != AVAuthorizationStatusAuthorized) return 0;

        SFSpeechRecognizer *rec = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:language ? [NSString stringWithUTF8String:language] : @"zh-CN"]];
        if (!rec) return -1; // 无中文语音模型（离线未下载/无网络）
        g_rec = rec;
        NSMutableString *text = [NSMutableString new];
        g_text = text;
        g_req = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
        g_req.shouldReportPartialResults = YES;
        SFSpeechAudioBufferRecognitionRequest *request = g_req;

#if TARGET_OS_IOS
        AVAudioSession *audioSession = AVAudioSession.sharedInstance;
        if (![audioSession setCategory:AVAudioSessionCategoryRecord mode:AVAudioSessionModeMeasurement options:0 error:nil] ||
            ![audioSession setActive:YES error:nil]) {
            pilotthu_speech_stop();
            return -1;
        }
#endif
        AVAudioEngine *engine = [[AVAudioEngine alloc] init];
        AVAudioInputNode *input = [engine inputNode];
        AVAudioFormat *fmt = [input outputFormatForBus:0];
        if (!fmt.channelCount || fmt.sampleRate <= 0) { pilotthu_speech_stop(); return -1; }
        [input installTapOnBus:0 bufferSize:4096 format:fmt block:^(AVAudioPCMBuffer *b, AVAudioTime *when) {
            (void)when;
            [request appendAudioPCMBuffer:b];
        }];
        [engine prepare];
        // 关键顺序（实测验证）：识别任务必须在引擎启动前创建——SFSpeechAudioBuffer
        // BufferRecognitionRequest 的音频必须晚于任务到达，且需实时节奏投喂，
        // 瞬时灌入会被静默丢弃（task 后建/一次性灌包 → 零结果零报错）。
        // 麦克风 tap 是天然逐帧实时的，满足节奏要求。
        [rec recognitionTaskWithRequest:g_req resultHandler:^(SFSpeechRecognitionResult *r, NSError *e) {
            // 部分结果持续覆盖（最终结果 >= 最后一次部分结果）
            (void)e;
            if (r != nil) {
                @synchronized(text) { [text setString:r.bestTranscription.formattedString]; }
            }
        }];
        NSError *err = nil;
        if (![engine startAndReturnError:&err]) {
            [input removeTapOnBus:0];
            pilotthu_speech_stop();
            g_text = nil;
            return -1;
        }
        g_engine = engine;
        return 1;
    }
    return 0;
}

/** 读取当前转写（调用方立即拷贝；UTF-8，无则空串） */
char *pilotthu_speech_poll(void) {
    NSMutableString *text = g_text;
    if (!text) return NULL;
    @synchronized(text) {
        return strdup(text.UTF8String);
    }
}

void pilotthu_speech_free(char *text) { free(text); }

/** 停止（最终文本仍可由 poll 拿一次；再次 start 前） */
void pilotthu_speech_stop(void) {
    if (@available(macOS 10.15, *)) {
        if (g_engine != nil) {
            [g_engine stop];
            [[g_engine inputNode] removeTapOnBus:0];
        }
        if (g_req != nil) [g_req endAudio]; // 尽快产出最终结果
        g_engine = nil; g_req = nil; g_rec = nil;
#if TARGET_OS_IOS
        [AVAudioSession.sharedInstance setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
#endif
    }
}
