Pod::Spec.new do |s|
  s.name           = 'YoutubeBackgroundUpload'
  s.version        = '0.1.0'
  s.summary        = 'SMARTBUKATSU background YouTube upload prototype'
  s.description    = s.summary
  s.homepage       = 'https://sharprise.jp/smartbukatsu/'
  s.license        = { :type => 'Proprietary' }
  s.author         = 'SharpRise'
  s.source         = { :git => '' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files   = '**/*.swift'
end
