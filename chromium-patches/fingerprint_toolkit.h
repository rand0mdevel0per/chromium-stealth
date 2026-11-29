#ifndef THIRD_PARTY_BLINK_RENDERER_CORE_PRIVACY_FINGERPRINT_TOOLKIT_H_
#define THIRD_PARTY_BLINK_RENDERER_CORE_PRIVACY_FINGERPRINT_TOOLKIT_H_

#include <stddef.h>
#include <stdint.h>
#include <memory>
#include "base/containers/span.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/text/wtf_string.h"
#include "third_party/blink/renderer/platform/wtf/vector.h"

namespace blink {
struct FingerprintConfig {
  String timezone;
  String language;
  String platform;
  String webgl_vendor;
  String webgl_renderer;
  String webgl_unmasked_vendor;
  String webgl_unmasked_renderer;
  int hardware_concurrency = 8;
  double latitude = 0;
  double longitude = 0;
};

class CORE_EXPORT FingerprintToolkit {
 public:
  FingerprintToolkit(uint64_t seed, const FingerprintConfig& config);
  static std::unique_ptr<FingerprintToolkit> CreateFromCommandLine();
  void PerturbImageData(base::span<uint8_t> data);
  void PerturbAudioBuffer(base::span<float> data);
  double PerturbRect(double value);
  const String& SpoofWebGLVendor() const { return config_.webgl_vendor; }
  const String& SpoofWebGLRenderer() const { return config_.webgl_renderer; }
  const String& SpoofUnmaskedWebGLVendor() const { return config_.webgl_unmasked_vendor; }
  const String& SpoofUnmaskedWebGLRenderer() const { return config_.webgl_unmasked_renderer; }
  int SpoofHardwareConcurrency() const { return config_.hardware_concurrency; }
  const String& GetPlatform() const { return config_.platform; }
  const String& GetLanguage() const { return config_.language; }
  const String& GetTimezone() const { return config_.timezone; }
  Vector<String> FilterFonts(const Vector<String>& system_fonts);
 private:
  uint64_t Mix(uint64_t index) const;
  uint64_t seed_;
  FingerprintConfig config_;
};
}  // namespace blink
#endif
