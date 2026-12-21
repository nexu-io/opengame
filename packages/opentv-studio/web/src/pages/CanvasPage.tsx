import { useLocation, useNavigationType } from 'react-router';
import { CanvasWorkspace } from '../components/canvas/CanvasWorkspace';
import { TemplateQuickEdit } from '../components/canvas/TemplateQuickEdit';

export function CanvasPage() {
  const location = useLocation();
  const navigation = useNavigationType();
  // Only the original remix navigation should offer guidance, never reload or Back.
  const showQuickEdit = navigation === 'PUSH' && location.state?.remixedTemplateId === 'tpl-comic-changan-16x9';
  return (
    <>
      {showQuickEdit && <TemplateQuickEdit key={location.key} />}
      <CanvasWorkspace />
    </>
  );
}

export default CanvasPage;
