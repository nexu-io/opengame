import GithubLogoIcon from 'open-design-ui/icons/github-fill';
import AppleLogoIcon from 'open-design-ui/icons/apple-fill';
import google from '../providers/models/google-color.svg';

export function AuthProviderIcon({ provider }: { provider: 'google' | 'github' | 'apple' }) {
  if (provider === 'google') return <img src={google} width={18} height={18} alt="" />;
  const Mark = provider === 'github' ? GithubLogoIcon : AppleLogoIcon;
  return <Mark aria-hidden="true" size={18} />;
}
