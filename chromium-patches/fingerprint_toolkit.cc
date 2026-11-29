#include "third_party/blink/renderer/core/privacy/fingerprint_toolkit.h"
#include <algorithm>
#include "base/command_line.h"
#include "base/strings/string_number_conversions.h"

namespace blink {
FingerprintToolkit::FingerprintToolkit(uint64_t seed, const FingerprintConfig& config)
    : seed_(seed), config_(config) {}

std::unique_ptr<FingerprintToolkit> FingerprintToolkit::CreateFromCommandLine() {
  const auto* cmd = base::CommandLine::ForCurrentProcess();
  if (!cmd->HasSwitch("fingerprint-seed")) return nullptr;
  uint64_t seed = 0;
  if (!base::StringToUint64(cmd->GetSwitchValueASCII("fingerprint-seed"), &seed))
    return nullptr;
  FingerprintConfig config;
  config.timezone = String(cmd->GetSwitchValueASCII("fingerprint-timezone"));
  config.language = String(cmd->GetSwitchValueASCII("fingerprint-language"));
  config.platform = String(cmd->GetSwitchValueASCII("fingerprint-platform"));
  config.webgl_vendor = String(cmd->GetSwitchValueASCII("fingerprint-webgl-vendor"));
  config.webgl_renderer = String(cmd->GetSwitchValueASCII("fingerprint-webgl-renderer"));
  config.webgl_unmasked_vendor = String(cmd->GetSwitchValueASCII("fingerprint-webgl-unmasked-vendor"));
  config.webgl_unmasked_renderer = String(cmd->GetSwitchValueASCII("fingerprint-webgl-unmasked-renderer"));
  int concurrency = 0;
  if (base::StringToInt(cmd->GetSwitchValueASCII("fingerprint-hardware-concurrency"), &concurrency) && concurrency > 0 && concurrency <= 1024)
    config.hardware_concurrency = concurrency;
  return std::make_unique<FingerprintToolkit>(seed, config);
}

uint64_t FingerprintToolkit::Mix(uint64_t index) const {
  uint64_t value = seed_ + index + 0x9e3779b97f4a7c15ULL;
  value = (value ^ (value >> 30)) * 0xbf58476d1ce4e5b9ULL;
  value = (value ^ (value >> 27)) * 0x94d049bb133111ebULL;
  return value ^ (value >> 31);
}

void FingerprintToolkit::PerturbImageData(base::span<uint8_t> data) {
  for (size_t i = 0; i + 3 < data.size(); i += 4) {
    if (!data[i + 3]) continue;  // Keep transparent and out-of-bounds pixels transparent.
    const uint64_t r = Mix(i);
    for (size_t c = 0; c < 3; ++c) {
      const int value = static_cast<int>(data[i + c]) + (((r >> c) & 1) ? 1 : -1);
      data[i + c] = static_cast<uint8_t>(std::clamp(value, 0, 255));
    }
  }
}

// These helpers are retained for future hooks; their presence is not a capability claim.
void FingerprintToolkit::PerturbAudioBuffer(base::span<float> data) {
  for (size_t i = 0; i < data.size(); i += 100)
    data[i] += (static_cast<double>(Mix(i) & 0xffff) / 65535.0 - 0.5) * 1e-7;
}
double FingerprintToolkit::PerturbRect(double value) {
  return value + (static_cast<double>(Mix(0) & 0xff) / 255.0 - 0.5) * 0.2;
}
Vector<String> FingerprintToolkit::FilterFonts(const Vector<String>& system_fonts) {
  static const char* const allowed[] = {"Arial", "Times New Roman", "Courier New", "Georgia", "Verdana", "Helvetica", "Tahoma", "Trebuchet MS"};
  Vector<String> result;
  for (const auto& font : system_fonts) for (const auto* name : allowed) {
    if (font == name) { result.push_back(font); break; }
  }
  return result;
}
}  // namespace blink
