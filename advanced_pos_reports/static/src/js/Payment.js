/** @odoo-module **/
import { ControlButtons } from "@point_of_sale/app/screens/product_screen/control_buttons/control_buttons";
import { patch } from "@web/core/utils/patch";
import { useService } from "@web/core/utils/hooks";
import { usePos } from "@point_of_sale/app/store/pos_hook";
import { PaymentSummaryPopup } from "./PaymentPopup";

patch(ControlButtons.prototype, {

        setup() {
            super.setup();
            this.pos = usePos();
            this.dialog = useService("dialog");

        },
        async onClickPaymentSummary() {

            await this.dialog.add(PaymentSummaryPopup,
                        { title: 'Payment Summary',}
                      );
        },
});
