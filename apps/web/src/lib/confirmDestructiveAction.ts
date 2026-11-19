import { ElMessageBox } from "element-plus";

export default function confirmDestructiveAction(title: string, message: string, confirmButtonText: string) {
  return ElMessageBox.confirm(message, title, {
    type: "warning",
    confirmButtonText,
    confirmButtonType: "danger",
    cancelButtonText: "取消",
    closeOnClickModal: false,
    autofocus: false,
  }).then(() => true, () => false);
}
